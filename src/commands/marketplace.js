// marketplace.js — `artemis search`, `artemis add` and `artemis recipes`.
//
// These commands turn any Docker Hub image into an Artemis recipe: a JSON
// service definition saved in ~/.artemis/recipes that the TUI deploys like a
// built-in. See docs/marketplace.md for the format and design.

import { parseArgs } from 'util';
import chalk from 'chalk';
import { createK8sClient } from '../k8s/client.js';
import {
  DockerHubError, formatImageRef, getRepository, hubUrl, inspectImage, parseImageRef, searchImages,
} from '../../web/lib/dockerhub.mjs';
import {
  BUILTIN_RESERVED, RECIPE_SCHEMA_VERSION, RecipeError,
  deleteRecipe, loadRecipes, readRecipe, recipesDir, slugifyId, suggestLocalPort, titleFromId,
  usedLocalPorts, writeRecipe,
} from '../../web/lib/recipes.mjs';

// ── Output helpers ───────────────────────────────────────────────────────────

const fail = (message, hint) => {
  console.error(chalk.red(`\n  ✗ ${message}`));
  if (hint) console.error(chalk.gray(`    ${hint}`));
  console.error('');
  process.exit(1);
};

const compact = (n) => Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const truncate = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function parse(args, options) {
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (err) {
    fail(err.message, 'Run `artemis help` for usage.');
  }
}

function explain(err) {
  if (err instanceof DockerHubError || err instanceof RecipeError) fail(err.message);
  throw err;
}

// ── artemis search <query> ───────────────────────────────────────────────────

export async function runSearch(args) {
  const { values, positionals } = parse(args, { limit: { type: 'string', short: 'n' } });
  const query = positionals.join(' ').trim();
  if (!query) fail('Usage: artemis search <query>', 'Example: artemis search mailpit');

  const limit = Math.min(Math.max(Number(values.limit) || 10, 1), 50);
  let results;
  try {
    results = await searchImages(query, { pageSize: limit });
  } catch (err) { explain(err); }

  console.log(chalk.cyan(`\n  🔭 Docker Hub results for "${query}"\n`));
  if (results.length === 0) {
    console.log(chalk.gray('  Nothing found. Try a broader search.\n'));
    return;
  }

  for (const r of results) {
    const badge = r.official ? chalk.green(' official') : '';
    console.log(`  ${chalk.white.bold(r.name.padEnd(32))} ${chalk.yellow(`★ ${compact(r.stars)}`.padEnd(9))} ${chalk.gray(`↓ ${compact(r.pulls)}`)}${badge}`);
    if (r.description) console.log(chalk.gray(`    ${truncate(r.description, 90)}`));
    console.log(chalk.blue(`    ${r.url}`));
  }
  console.log(chalk.gray(`\n  Add one with ${chalk.white(`artemis add ${results[0].name}`)}\n`));
}

// ── artemis add <image[:tag]> ────────────────────────────────────────────────

// "8025" → container 8025 (local chosen for you); "18025:8025" → local 18025 → container 8025.
// Same order as `docker run -p host:container`.
function parsePortFlag(value) {
  const m = /^(?:(\d{1,5}):)?(\d{1,5})$/.exec(value);
  if (!m) fail(`Invalid --port "${value}"`, 'Use --port 8025 or --port 18025:8025 (local:container).');
  return { local: m[1] ? Number(m[1]) : null, containerPort: Number(m[2]) };
}

function parseEnvFlag(value) {
  const eq = value.indexOf('=');
  if (eq < 1) fail(`Invalid --env "${value}"`, 'Use --env NAME=value.');
  return { name: value.slice(0, eq), value: value.slice(eq + 1) };
}

export async function runAdd(args) {
  const { values, positionals } = parse(args, {
    id:          { type: 'string' },
    name:        { type: 'string' },
    description: { type: 'string' },
    port:        { type: 'string', multiple: true, short: 'p' },
    env:         { type: 'string', multiple: true, short: 'e' },
    volume:      { type: 'string', short: 'v' },
    size:        { type: 'string' },
    conn:        { type: 'string', multiple: true },
    'no-volume': { type: 'boolean' },
    'no-inspect':{ type: 'boolean' },
    force:       { type: 'boolean', short: 'f' },
  });

  const input = positionals[0];
  if (!input || positionals.length > 1) {
    fail('Usage: artemis add <image[:tag]> [options]', 'Example: artemis add axllent/mailpit');
  }
  const ref = parseImageRef(input);
  if (!ref) fail(`"${input}" is not a valid image reference`, 'Examples: redis:7, axllent/mailpit:latest, ghcr.io/org/app:1.0');

  const image = formatImageRef(ref);
  console.log(chalk.cyan(`\n  🛰️  Adding ${image} to your recipes\n`));

  // Check the id before any network call: inspecting costs a Docker Hub pull.
  const id = values.id ?? slugifyId(ref.repository);
  if (BUILTIN_RESERVED.ids.includes(id)) {
    fail(`"${id}" is a built-in service`, `Pick another id, e.g. --id ${id}-custom`);
  }
  try {
    if (!values.force && readRecipe(id)) {
      fail(`A recipe named "${id}" already exists`, 'Use --force to replace it, or --id to pick another id.');
    }
  } catch (err) {
    if (!values.force) explain(err); // an invalid existing file can be replaced with --force
  }

  // 1. Read exposed ports, volumes and the digest from Docker Hub (no Docker needed).
  let inspected = null;
  if (ref.isDockerHub && !values['no-inspect']) {
    try {
      inspected = await inspectImage(image);
      const ports = inspected.exposedPorts.map(p => p.containerPort).join(', ') || 'none';
      console.log(chalk.green(`  ✓ Inspected image`) + chalk.gray(`  ports: ${ports}  volumes: ${inspected.volumes.join(', ') || 'none'}`));
    } catch (err) {
      if (!(err instanceof DockerHubError)) throw err;
      console.log(chalk.yellow(`  ⚠ Could not inspect the image: ${err.message}`));
    }
  }

  // 2. Docker Hub description, for the TUI and Mission Control (best effort).
  let repoInfo = null;
  if (ref.isDockerHub && !values.description) {
    try { repoInfo = await getRepository(ref.repository); } catch { /* optional */ }
  }

  // 3. Ports: flags win; otherwise the image's EXPOSE list. Local ports avoid every
  //    built-in, Mission Control (4000) and the user's other recipes.
  const { recipes: existing } = loadRecipes();
  const used = usedLocalPorts(existing.filter(r => r.id !== id));

  const requested = values.port?.map(parsePortFlag)
    ?? (inspected?.exposedPorts ?? []).map(p => ({ local: null, containerPort: p.containerPort }));
  if (requested.length === 0) {
    fail('No ports to expose', `The image doesn't declare any. Pass one or more with --port, e.g. --port 8080.`);
  }
  const ports = requested.map(p => {
    const local = p.local ?? suggestLocalPort(p.containerPort, used);
    used.add(local);
    return { name: `p${p.containerPort}`, containerPort: p.containerPort, local };
  });

  // 4. Storage: --volume wins, then the image's first VOLUME, unless --no-volume.
  const mountPath = values['no-volume'] ? null : values.volume ?? inspected?.volumes?.[0] ?? null;
  const pvc = mountPath ? { size: values.size ?? '1Gi', mountPath } : null;

  const recipe = {
    schema: RECIPE_SCHEMA_VERSION,
    id,
    name: values.name ?? titleFromId(id),
    description: values.description ?? repoInfo?.description ?? '',
    image,
    ...(ref.digest || inspected?.digest ? { digest: ref.digest ?? inspected.digest } : {}),
    source: ref.isDockerHub
      ? { registry: 'docker.io', repository: ref.repository, url: hubUrl(ref.repository) }
      : { registry: ref.registry, repository: ref.repository },
    ports,
    env: (values.env ?? []).map(parseEnvFlag),
    pvc,
    ...(values.conn?.length ? { connectionStrings: values.conn } : {}),
  };

  let saved;
  try {
    saved = writeRecipe(recipe, { overwrite: Boolean(values.force) });
  } catch (err) { explain(err); }

  const r = saved.recipe;
  console.log(chalk.green(`  ✓ Saved recipe "${r.id}"`) + chalk.gray(`  ${saved.file}`));
  console.log('');
  for (const p of r.ports) console.log(chalk.gray(`    localhost:${String(p.local).padEnd(6)}→ container ${p.containerPort}`));
  if (r.pvc) console.log(chalk.gray(`    storage     ${r.pvc.size} at ${r.pvc.mountPath}`));
  if (r.digest) console.log(chalk.gray(`    digest      ${r.digest.slice(0, 19)}…`));
  if (r.source?.url) console.log(chalk.blue(`    ${r.source.url}`));
  for (const w of saved.warnings) console.log(chalk.yellow(`  ⚠ ${w}`));

  console.log(chalk.gray(`\n  Launch it: run ${chalk.white('artemis')} and pick ${chalk.white(r.name)} under Custom.\n`));
}

// ── artemis recipes [list|show|export|remove] ────────────────────────────────

async function isDeployed(id) {
  // Best effort: if there is no cluster to ask, assume it isn't deployed.
  try {
    const { appsV1Api } = createK8sClient();
    await appsV1Api.readNamespacedDeployment({ name: `artemis-${id}`, namespace: 'default' });
    return true;
  } catch {
    return false;
  }
}

export async function runRecipes(args) {
  const { values, positionals } = parse(args, { force: { type: 'boolean', short: 'f' } });
  const [sub = 'list', id] = positionals;

  if (sub === 'list') {
    const { recipes, invalid, warnings } = loadRecipes();
    console.log(chalk.cyan('\n  📦 Your recipes') + chalk.gray(`  ${recipesDir()}\n`));
    if (recipes.length === 0 && invalid.length === 0) {
      console.log(chalk.gray(`  None yet. Find an image with ${chalk.white('artemis search <query>')}, then ${chalk.white('artemis add <image>')}.\n`));
      return;
    }
    for (const r of recipes) {
      const ports = r.ports.map(p => p.local).join(', ');
      console.log(`  ${chalk.white.bold(r.id.padEnd(20))} ${chalk.gray(r.image.padEnd(36))} ${chalk.cyan(`localhost:${ports}`)}`);
      for (const w of warnings[r.id] ?? []) console.log(chalk.yellow(`    ⚠ ${w}`));
    }
    for (const bad of invalid) {
      console.log(chalk.red(`  ✗ ${bad.file}`));
      for (const e of bad.errors) console.log(chalk.gray(`      ${e}`));
    }
    console.log('');
    return;
  }

  if (!id) fail(`Usage: artemis recipes ${sub} <id>`);

  let recipe;
  try { recipe = readRecipe(id); } catch (err) { explain(err); }
  if (!recipe) fail(`No recipe named "${id}"`, 'Run `artemis recipes list` to see yours.');

  if (sub === 'show') {
    console.log('');
    console.log(chalk.white.bold(`  ${recipe.name}`) + chalk.gray(`  (${recipe.id})`));
    if (recipe.description) console.log(chalk.gray(`  ${recipe.description}`));
    console.log(chalk.gray(`\n  image   ${recipe.image}`));
    if (recipe.digest) console.log(chalk.gray(`  digest  ${recipe.digest}`));
    if (recipe.source?.url) console.log(chalk.blue(`  ${recipe.source.url}`));
    console.log('');
    for (const cs of recipe.connectionStrings) console.log(chalk.cyan(`  ${cs}`));
    console.log('');
    return;
  }

  if (sub === 'export') {
    // Raw JSON on stdout so it can be piped into a file or shared.
    process.stdout.write(JSON.stringify(recipe, null, 2) + '\n');
    return;
  }

  if (sub === 'remove' || sub === 'rm') {
    if (!values.force && await isDeployed(id)) {
      fail(`"${id}" is still deployed`, 'Run `artemis down` first so its Kubernetes resources are cleaned up, or pass --force.');
    }
    deleteRecipe(id);
    console.log(chalk.green(`\n  ✓ Removed recipe "${id}"\n`));
    return;
  }

  fail(`Unknown recipes command "${sub}"`, 'Use list, show <id>, export <id> or remove <id>.');
}
