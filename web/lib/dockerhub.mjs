// dockerhub.mjs — Docker Hub search, tags, links and image inspection.
//
// Shared by the CLI (bundled into dist/cli.js by esbuild) and Mission Control
// (imported by Next route handlers). It must stay dependency-free and only use
// Node built-ins plus the global fetch, so both sides can load it.
//
// Two different Docker Hub APIs are used:
//   hub.docker.com/v2/...        → search and tag metadata (not pull-limited)
//   registry-1.docker.io/v2/...  → manifests and image config (each manifest
//                                   GET counts against the anonymous pull limit)

const HUB_API      = 'https://hub.docker.com/v2';
const AUTH_URL     = 'https://auth.docker.io/token';
const REGISTRY_URL = 'https://registry-1.docker.io/v2';
const TIMEOUT_MS   = 8000;

const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

export class DockerHubError extends Error {
  /** @param {string} message @param {{ status?: number, rateLimited?: boolean }} [info] */
  constructor(message, info = {}) {
    super(message);
    this.name = 'DockerHubError';
    this.status = info.status;
    this.rateLimited = Boolean(info.rateLimited);
  }
}

// ── Image references ─────────────────────────────────────────────────────────

const PATH_COMPONENT = /^[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*$/;
const TAG            = /^[\w][\w.-]{0,127}$/;
const DIGEST         = /^sha256:[a-f0-9]{64}$/;
const DOCKER_HUB_HOSTS = new Set(['docker.io', 'index.docker.io', 'registry-1.docker.io']);

/**
 * Parse an image reference such as "postgres", "axllent/mailpit:v1.21",
 * "ghcr.io/org/app:1.0" or "redis@sha256:…".
 *
 * @param {string} input
 * @returns {null | {
 *   registry: string, repository: string, tag: string | null, digest: string | null,
 *   isDockerHub: boolean, official: boolean
 * }}
 */
export function parseImageRef(input) {
  if (typeof input !== 'string') return null;
  let rest = input.trim();
  if (!rest || /\s/.test(rest)) return null;

  let digest = null;
  const at = rest.indexOf('@');
  if (at !== -1) {
    digest = rest.slice(at + 1);
    rest = rest.slice(0, at);
    if (!DIGEST.test(digest)) return null;
  }

  let tag = null;
  const lastSlash = rest.lastIndexOf('/');
  const lastColon = rest.lastIndexOf(':');
  if (lastColon > lastSlash) {
    tag = rest.slice(lastColon + 1);
    rest = rest.slice(0, lastColon);
    if (!TAG.test(tag)) return null;
  }

  const parts = rest.split('/');
  let registry = 'docker.io';
  // The first component is a registry host when it looks like one.
  if (parts.length > 1 && (parts[0].includes('.') || parts[0].includes(':') || parts[0] === 'localhost')) {
    registry = parts.shift();
    if (DOCKER_HUB_HOSTS.has(registry)) registry = 'docker.io';
  }
  if (parts.length === 0 || !parts.every(p => PATH_COMPONENT.test(p))) return null;

  const isDockerHub = registry === 'docker.io';
  if (isDockerHub && parts.length === 1) parts.unshift('library');
  const repository = parts.join('/');
  if (!tag && !digest) tag = 'latest';

  return {
    registry,
    repository,
    tag,
    digest,
    isDockerHub,
    official: isDockerHub && repository.startsWith('library/'),
  };
}

/**
 * Short, deployable form of a parsed reference:
 * library images drop "docker.io/library/", other Hub images drop "docker.io/".
 */
export function formatImageRef(ref) {
  let name;
  if (ref.isDockerHub) name = ref.official ? ref.repository.slice('library/'.length) : ref.repository;
  else name = `${ref.registry}/${ref.repository}`;
  return `${name}${ref.tag ? `:${ref.tag}` : ''}${ref.digest ? `@${ref.digest}` : ''}`;
}

/** Link to an image's page on Docker Hub. */
export function hubUrl(repository) {
  const repo = repository.includes('/') ? repository : `library/${repository}`;
  return repo.startsWith('library/')
    ? `https://hub.docker.com/_/${repo.slice('library/'.length)}`
    : `https://hub.docker.com/r/${repo}`;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

async function request(url, init = {}) {
  let res;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new DockerHubError(timedOut
      ? `Docker Hub did not respond within ${TIMEOUT_MS / 1000}s`
      : `Could not reach Docker Hub (${err?.cause?.code ?? err?.message ?? 'network error'})`);
  }
  if (res.status === 429) {
    throw new DockerHubError(
      'Docker Hub rate limit reached. Wait a while, or run `docker login` to raise the limit.',
      { status: 429, rateLimited: true },
    );
  }
  if (!res.ok) {
    throw new DockerHubError(
      res.status === 404 ? `Not found on Docker Hub: ${url}` : `Docker Hub returned HTTP ${res.status}`,
      { status: res.status },
    );
  }
  return res;
}

const getJson = async (url, init) => (await request(url, init)).json();

// ── Search and tags ──────────────────────────────────────────────────────────

/** Normalise a /v2/search/repositories response. Exported for tests. */
export function normalizeSearchResults(json) {
  return (json?.results ?? []).map(r => {
    const repository = r.repo_name.includes('/') ? r.repo_name : `library/${r.repo_name}`;
    return {
      repository,
      name: repository.startsWith('library/') ? repository.slice('library/'.length) : repository,
      description: r.short_description ?? '',
      stars: r.star_count ?? 0,
      pulls: r.pull_count ?? 0,
      official: Boolean(r.is_official),
      url: hubUrl(repository),
    };
  });
}

/** Search Docker Hub repositories. */
export async function searchImages(query, { pageSize = 20 } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const url = `${HUB_API}/search/repositories/?query=${encodeURIComponent(q)}&page_size=${pageSize}`;
  return normalizeSearchResults(await getJson(url));
}

/** Repository details (description, stars, pulls) for one image. */
export async function getRepository(repository) {
  const j = await getJson(`${HUB_API}/repositories/${repository}/`);
  return {
    repository,
    description: j.description ?? '',
    stars: j.star_count ?? 0,
    pulls: j.pull_count ?? 0,
    official: repository.startsWith('library/'),
    url: hubUrl(repository),
  };
}

/** Normalise a /v2/repositories/{repo}/tags response. Exported for tests. */
export function normalizeTags(json) {
  return (json?.results ?? []).map(t => ({
    name: t.name,
    digest: t.digest ?? null,
    lastUpdated: t.last_updated ?? null,
    size: t.full_size ?? null,
    platforms: (t.images ?? [])
      .filter(i => i.os && i.architecture && i.os !== 'unknown')
      .map(i => `${i.os}/${i.architecture}${i.variant ? `/${i.variant}` : ''}`),
  }));
}

/** Most recently updated tags of a repository. */
export async function listTags(repository, { pageSize = 25 } = {}) {
  const url = `${HUB_API}/repositories/${repository}/tags?page_size=${pageSize}&ordering=last_updated`;
  return normalizeTags(await getJson(url));
}

// ── Image inspection (registry API) ──────────────────────────────────────────

/**
 * Pick the manifest for a platform from an OCI index / Docker manifest list.
 * Falls back to the first Linux manifest. Exported for tests.
 */
export function pickPlatformManifest(index, { os = 'linux', architecture = 'amd64' } = {}) {
  const manifests = (index?.manifests ?? []).filter(m => m.platform?.os !== 'unknown');
  return manifests.find(m => m.platform?.os === os && m.platform?.architecture === architecture)
      ?? manifests.find(m => m.platform?.os === 'linux')
      ?? null;
}

/**
 * Pull the useful bits out of an image config blob. Only TCP ports are kept,
 * because Artemis Services are TCP. Exported for tests.
 */
export function summarizeImageConfig(blob) {
  const config = blob?.config ?? {};
  const exposedPorts = Object.keys(config.ExposedPorts ?? {})
    .map(key => {
      const [port, protocol = 'tcp'] = key.split('/');
      return { containerPort: Number(port), protocol };
    })
    .filter(p => p.protocol === 'tcp' && Number.isInteger(p.containerPort) && p.containerPort > 0)
    .sort((a, b) => a.containerPort - b.containerPort);
  return {
    exposedPorts,
    volumes: Object.keys(config.Volumes ?? {}),
    env: (config.Env ?? []).filter(e => !e.startsWith('PATH=')),
  };
}

/**
 * Read an image's exposed ports, volumes and digest straight from Docker Hub,
 * without needing a local Docker daemon.
 *
 * @param {string} reference e.g. "axllent/mailpit:latest"
 * @param {{ os?: string, architecture?: string }} [platform] defaults to linux/amd64
 */
export async function inspectImage(reference, platform = undefined) {
  const ref = parseImageRef(reference);
  if (!ref) throw new DockerHubError(`Not a valid image reference: ${reference}`);
  if (!ref.isDockerHub) {
    throw new DockerHubError(`Only Docker Hub images can be inspected (got ${ref.registry}). Pass --port instead.`);
  }

  const { token } = await getJson(
    `${AUTH_URL}?service=registry.docker.io&scope=repository:${ref.repository}:pull`,
  );
  const headers = { Authorization: `Bearer ${token}`, Accept: MANIFEST_ACCEPT };
  const manifestUrl = (r) => `${REGISTRY_URL}/${ref.repository}/manifests/${r}`;

  const topRes  = await request(manifestUrl(ref.digest ?? ref.tag), { headers });
  const digest  = topRes.headers.get('docker-content-digest') ?? ref.digest ?? null;
  let manifest  = await topRes.json();

  if (Array.isArray(manifest.manifests)) {
    const chosen = pickPlatformManifest(manifest, platform);
    if (!chosen) throw new DockerHubError(`${reference} has no Linux image`);
    manifest = await getJson(manifestUrl(chosen.digest), { headers });
  }
  if (!manifest.config?.digest) throw new DockerHubError(`Unexpected manifest format for ${reference}`);

  const blob = await getJson(`${REGISTRY_URL}/${ref.repository}/blobs/${manifest.config.digest}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  return { reference: formatImageRef(ref), digest, ...summarizeImageConfig(blob) };
}
