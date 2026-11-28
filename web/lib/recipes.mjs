// recipes.mjs — The Artemis recipe format: schema, validation and storage.
//
// A recipe is a JSON service definition saved in $ARTEMIS_HOME/recipes/<id>.json
// (default ~/.artemis/recipes). It has the same shape as a built-in entry in
// src/services/catalog.js, plus where its image came from. Recipes are data
// only: no commands, hooks or scripts. See docs/marketplace.md.
//
// Shared by the CLI (bundled by esbuild) and Mission Control (Next route
// handlers), so it must stay dependency-free.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseImageRef } from './dockerhub.mjs';

export const RECIPE_SCHEMA_VERSION = 1;

// Mission Control always owns this local port.
export const MISSION_CONTROL_PORT = 4000;

// Built-in service ids and the local ports they forward to. build.js fails the
// build if this drifts from src/services/catalog.js and src/services/forwards.js.
export const BUILTIN_RESERVED = {
  ids: ['postgres', 'redis', 'mongodb', 'mysql', 'minio', 'prometheus', 'grafana', 'rabbitmq'],
  localPorts: [5432, 6379, 27017, 3306, 9000, 9001, 9090, 3000, 5672, 15672],
};

const ID_RE        = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;        // DNS-1123 label, ≤ 40 chars
const PORT_NAME_RE = /^(?=.{1,15}$)(?=.*[a-z])[a-z0-9]+(?:-[a-z0-9]+)*$/;    // IANA_SVC_NAME, ≤ 15 chars
const ENV_NAME_RE  = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const SIZE_RE      = /^[1-9]\d*(Mi|Gi|Ti)$/;
const DIGEST_RE    = /^sha256:[a-f0-9]{64}$/;

// Container ports that usually speak HTTP, used for default connection strings.
const HTTP_PORTS = new Set([80, 3000, 4200, 5000, 5601, 7700, 8000, 8025, 8080, 8081, 8088, 8888, 9000, 9001, 9090, 15672]);

export class RecipeError extends Error {
  /**
   * @param {string} message
   * @param {string[]} [errors]
   * @param {'invalid' | 'exists' | 'unavailable'} [code]
   */
  constructor(message, errors = [], code = 'invalid') {
    super(errors.length ? `${message}: ${errors.join('; ')}` : message);
    this.name = 'RecipeError';
    this.errors = errors;
    this.code = code;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const isPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;

/** Turn "axllent/mailpit" or "My App" into a valid recipe id ("mailpit", "my-app"). */
export function slugifyId(input) {
  const last = String(input ?? '').split('/').pop().split(/[:@]/)[0];
  return last.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-$/, '');
}

/** Human-friendly name from an id: "mailpit" → "Mailpit", "my-app" → "My App". */
export function titleFromId(id) {
  return String(id).split('-').filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/**
 * Pick a free local port for a container port. Ports below 1024 or already in
 * use are moved up by 10000 (80 → 10080, 3000 → 13000).
 *
 * @param {number} containerPort
 * @param {Iterable<number>} used
 */
export function suggestLocalPort(containerPort, used = []) {
  const taken = new Set([...used, MISSION_CONTROL_PORT]);
  let port = containerPort;
  while ((port < 1024 || taken.has(port)) && port + 10000 <= 65535) port += 10000;
  if (!taken.has(port) && port >= 1024) return port;
  for (let p = 20000; p <= 65535; p++) if (!taken.has(p)) return p;
  throw new RecipeError('No free local port available', [], 'unavailable');
}

/** Default connection strings for a recipe's ports. */
export function defaultConnectionStrings(ports) {
  return ports.map(p => (HTTP_PORTS.has(p.containerPort) || /http|web|ui/.test(p.name ?? ''))
    ? `http://localhost:${p.local}`
    : `localhost:${p.local}`);
}

// ── Validation ───────────────────────────────────────────────────────────────

/**
 * Validate and normalise a recipe.
 *
 * Errors make the recipe unusable. Warnings are local-port clashes that only
 * matter if both services run at the same time.
 *
 * @param {unknown} input
 * @param {{ otherRecipes?: Array<{ id: string, ports: Array<{ local: number }> }> }} [context]
 * @returns {{ ok: boolean, errors: string[], warnings: string[], recipe: any }}
 */
export function validateRecipe(input, { otherRecipes = [] } = {}) {
  const errors = [];
  const warnings = [];
  const r = input && typeof input === 'object' && !Array.isArray(input) ? input : null;
  if (!r) return { ok: false, errors: ['Recipe must be a JSON object'], warnings, recipe: null };

  if (r.schema !== RECIPE_SCHEMA_VERSION) errors.push(`schema must be ${RECIPE_SCHEMA_VERSION}`);

  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) {
    errors.push('id must be lowercase letters, digits and dashes (max 40, no leading/trailing dash)');
  } else if (BUILTIN_RESERVED.ids.includes(r.id)) {
    errors.push(`id "${r.id}" is a built-in service; choose another id`);
  }

  if (typeof r.name !== 'string' || !r.name.trim() || r.name.length > 60) errors.push('name is required (max 60 characters)');
  if (r.description != null && typeof r.description !== 'string') errors.push('description must be a string');

  const ref = parseImageRef(r.image);
  if (!ref) errors.push('image must be a valid image reference, e.g. "axllent/mailpit:latest"');
  if (r.digest != null && !DIGEST_RE.test(r.digest)) errors.push('digest must look like sha256:<64 hex chars>');

  if (r.source != null) {
    if (typeof r.source !== 'object') errors.push('source must be an object');
    else if (r.source.url != null && !/^https:\/\//.test(r.source.url)) errors.push('source.url must be an https URL');
  }

  // Ports
  const ports = Array.isArray(r.ports) ? r.ports : null;
  if (!ports || ports.length === 0 || ports.length > 10) {
    errors.push('ports must list 1–10 ports');
  } else {
    const seenContainer = new Set(), seenLocal = new Set(), seenName = new Set();
    ports.forEach((p, i) => {
      if (!p || typeof p !== 'object') { errors.push(`ports[${i}] must be an object`); return; }
      if (!isPort(p.containerPort)) errors.push(`ports[${i}].containerPort must be 1–65535`);
      if (!isPort(p.local)) errors.push(`ports[${i}].local must be 1–65535`);
      if (p.name != null && (typeof p.name !== 'string' || !PORT_NAME_RE.test(p.name))) {
        errors.push(`ports[${i}].name must be ≤15 lowercase letters/digits/dashes and contain a letter`);
      }
      if (seenContainer.has(p.containerPort)) errors.push(`containerPort ${p.containerPort} is listed twice`);
      if (seenLocal.has(p.local)) errors.push(`local port ${p.local} is listed twice`);
      if (p.name && seenName.has(p.name)) errors.push(`port name "${p.name}" is listed twice`);
      seenContainer.add(p.containerPort); seenLocal.add(p.local); if (p.name) seenName.add(p.name);

      if (p.local === MISSION_CONTROL_PORT) errors.push(`local port ${MISSION_CONTROL_PORT} is reserved for Mission Control`);
      else if (BUILTIN_RESERVED.localPorts.includes(p.local)) warnings.push(`local port ${p.local} is also used by a built-in service`);
      for (const other of otherRecipes) {
        if (other.id !== r.id && other.ports?.some(op => op.local === p.local)) {
          warnings.push(`local port ${p.local} is also used by recipe "${other.id}"`);
        }
      }
    });
  }

  // Env and args
  const env = r.env ?? [];
  if (!Array.isArray(env)) errors.push('env must be an array');
  else env.forEach((e, i) => {
    if (!e || typeof e.name !== 'string' || !ENV_NAME_RE.test(e.name)) errors.push(`env[${i}].name is not a valid variable name`);
    if (!e || typeof e.value !== 'string') errors.push(`env[${i}].value must be a string`);
  });
  if (r.args != null && (!Array.isArray(r.args) || !r.args.every(a => typeof a === 'string'))) {
    errors.push('args must be an array of strings');
  }

  // Storage
  const pvc = r.pvc ?? null;
  if (pvc !== null) {
    if (typeof pvc !== 'object') errors.push('pvc must be an object or null');
    else {
      if (typeof pvc.size !== 'string' || !SIZE_RE.test(pvc.size)) errors.push('pvc.size must look like "1Gi" or "512Mi"');
      if (typeof pvc.mountPath !== 'string' || !pvc.mountPath.startsWith('/')) errors.push('pvc.mountPath must be an absolute path');
    }
  }

  if (r.connectionStrings != null && (!Array.isArray(r.connectionStrings) || !r.connectionStrings.every(s => typeof s === 'string'))) {
    errors.push('connectionStrings must be an array of strings');
  }

  if (errors.length) return { ok: false, errors, warnings, recipe: null };

  const normalizedPorts = ports.map(p => ({ name: p.name ?? `p${p.containerPort}`, containerPort: p.containerPort, local: p.local }));
  const recipe = {
    schema: RECIPE_SCHEMA_VERSION,
    id: r.id,
    name: r.name.trim(),
    description: r.description ?? '',
    image: r.image.trim(),
    ...(r.digest ? { digest: r.digest } : {}),
    ...(r.source ? { source: r.source } : {}),
    ports: normalizedPorts,
    env,
    ...(r.args?.length ? { args: r.args } : {}),
    pvc,
    connectionStrings: r.connectionStrings?.length ? r.connectionStrings : defaultConnectionStrings(normalizedPorts),
  };
  return { ok: true, errors, warnings, recipe };
}

// ── Storage ──────────────────────────────────────────────────────────────────

export function artemisHome() {
  return process.env.ARTEMIS_HOME || join(homedir(), '.artemis');
}

export function recipesDir() {
  return join(artemisHome(), 'recipes');
}

function recipePath(id) {
  // Only ids that pass validation can become paths, which rules out traversal.
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new RecipeError(`Invalid recipe id "${id}"`);
  return join(recipesDir(), `${id}.json`);
}

/**
 * Read every recipe file.
 * @returns {{ recipes: any[], invalid: Array<{ file: string, errors: string[] }>, warnings: Record<string, string[]> }}
 */
export function loadRecipes() {
  const dir = recipesDir();
  const result = { recipes: [], invalid: [], warnings: {} };
  if (!existsSync(dir)) return result;

  const parsed = [];
  for (const file of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
    const full = join(dir, file);
    try {
      parsed.push({ file: full, data: JSON.parse(readFileSync(full, 'utf8')) });
    } catch (err) {
      result.invalid.push({ file: full, errors: [`not valid JSON (${err.message})`] });
    }
  }

  const raw = parsed.map(p => p.data).filter(d => d && typeof d === 'object');
  for (const { file, data } of parsed) {
    const { ok, errors, warnings, recipe } = validateRecipe(data, { otherRecipes: raw });
    if (!ok) { result.invalid.push({ file, errors }); continue; }
    if (`${recipe.id}.json` !== file.split(/[\\/]/).pop()) {
      result.invalid.push({ file, errors: [`file name must be ${recipe.id}.json`] });
      continue;
    }
    result.recipes.push(recipe);
    if (warnings.length) result.warnings[recipe.id] = warnings;
  }
  return result;
}

/** Read one recipe by id, or null if it does not exist. */
export function readRecipe(id) {
  const file = recipePath(id);
  if (!existsSync(file)) return null;
  const { ok, errors, recipe } = validateRecipe(JSON.parse(readFileSync(file, 'utf8')));
  if (!ok) throw new RecipeError(`Recipe ${id} is invalid`, errors);
  return recipe;
}

/**
 * Validate and save a recipe atomically.
 * @param {unknown} input
 * @param {{ overwrite?: boolean }} [options]
 * @returns {{ recipe: any, warnings: string[], file: string }}
 */
export function writeRecipe(input, { overwrite = false } = {}) {
  const others = loadRecipes().recipes;
  const { ok, errors, warnings, recipe } = validateRecipe(input, { otherRecipes: others });
  if (!ok) throw new RecipeError('Recipe is invalid', errors);

  const file = recipePath(recipe.id);
  if (existsSync(file) && !overwrite) {
    throw new RecipeError(`A recipe named "${recipe.id}" already exists`, ['replace it (--force) or pick another id (--id)'], 'exists');
  }
  mkdirSync(recipesDir(), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(recipe, null, 2) + '\n', 'utf8');
  renameSync(tmp, file);
  return { recipe, warnings, file };
}

/** Delete a recipe. Returns false if it did not exist. */
export function deleteRecipe(id) {
  const file = recipePath(id);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

/** Every local port already taken by built-ins and saved recipes. */
export function usedLocalPorts(recipes = loadRecipes().recipes) {
  return new Set([
    MISSION_CONTROL_PORT,
    ...BUILTIN_RESERVED.localPorts,
    ...recipes.flatMap(r => r.ports.map(p => p.local)),
  ]);
}
