// Tests for web/lib/dockerhub.mjs — reference parsing, links and response parsing.
// Run with: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  formatImageRef, hubUrl, normalizeSearchResults, normalizeTags, parseImageRef,
  pickPlatformManifest, summarizeImageConfig,
} from '../web/lib/dockerhub.mjs';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

test('parseImageRef: official images get the library/ namespace and a latest tag', () => {
  assert.deepEqual(parseImageRef('postgres'), {
    registry: 'docker.io', repository: 'library/postgres', tag: 'latest', digest: null, isDockerHub: true, official: true,
  });
  assert.equal(parseImageRef('redis:7-alpine').tag, '7-alpine');
});

test('parseImageRef: namespaced, registry and digest references', () => {
  const mailpit = parseImageRef('axllent/mailpit:v1.21');
  assert.equal(mailpit.repository, 'axllent/mailpit');
  assert.equal(mailpit.official, false);

  const ghcr = parseImageRef('ghcr.io/org/app:1.0');
  assert.equal(ghcr.registry, 'ghcr.io');
  assert.equal(ghcr.isDockerHub, false);

  const local = parseImageRef('localhost:5000/team/api');
  assert.equal(local.registry, 'localhost:5000');
  assert.equal(local.tag, 'latest');

  const digest = 'sha256:' + 'a'.repeat(64);
  const pinned = parseImageRef(`nginx@${digest}`);
  assert.equal(pinned.digest, digest);
  assert.equal(pinned.tag, null);

  assert.equal(parseImageRef('docker.io/library/nginx:1').repository, 'library/nginx');
});

test('parseImageRef: rejects invalid references', () => {
  for (const bad of ['', '   ', 'Upper/Case', 'has space', 'nginx:', 'nginx@sha256:short', 'a//b', '-bad', 42, null]) {
    assert.equal(parseImageRef(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test('formatImageRef: shortest deployable form', () => {
  assert.equal(formatImageRef(parseImageRef('docker.io/library/postgres:16')), 'postgres:16');
  assert.equal(formatImageRef(parseImageRef('axllent/mailpit')), 'axllent/mailpit:latest');
  assert.equal(formatImageRef(parseImageRef('ghcr.io/org/app:1.0')), 'ghcr.io/org/app:1.0');
});

test('hubUrl: official images use /_/, others /r/', () => {
  assert.equal(hubUrl('library/postgres'), 'https://hub.docker.com/_/postgres');
  assert.equal(hubUrl('postgres'), 'https://hub.docker.com/_/postgres');
  assert.equal(hubUrl('axllent/mailpit'), 'https://hub.docker.com/r/axllent/mailpit');
});

test('normalizeSearchResults: maps Docker Hub search results', () => {
  const [pg, mailpit] = normalizeSearchResults(fixture('hub-search.json'));
  assert.equal(pg.repository, 'library/postgres');
  assert.equal(pg.name, 'postgres');
  assert.equal(pg.official, true);
  assert.equal(pg.url, 'https://hub.docker.com/_/postgres');
  assert.equal(mailpit.name, 'axllent/mailpit');
  assert.equal(mailpit.stars, 123);
  assert.deepEqual(normalizeSearchResults({}), []);
});

test('normalizeTags: keeps real platforms only', () => {
  const [edge] = normalizeTags(fixture('hub-tags.json'));
  assert.equal(edge.name, 'edge');
  assert.deepEqual(edge.platforms, ['linux/amd64', 'linux/arm64/v8']);
});

test('pickPlatformManifest: linux/amd64 first, then any linux entry', () => {
  const index = fixture('registry-index.json');
  assert.equal(pickPlatformManifest(index).platform.architecture, 'amd64');
  assert.equal(pickPlatformManifest(index, { architecture: 'arm64' }).platform.architecture, 'arm64');
  assert.equal(pickPlatformManifest(index, { architecture: 'riscv64' }).platform.os, 'linux');
  assert.equal(pickPlatformManifest({ manifests: [] }), null);
});

test('summarizeImageConfig: TCP ports sorted, volumes kept, PATH dropped', () => {
  const summary = summarizeImageConfig(fixture('image-config.json'));
  assert.deepEqual(summary.exposedPorts.map(p => p.containerPort), [1025, 1110, 8025]);
  assert.deepEqual(summary.volumes, ['/data']);
  assert.deepEqual(summary.env, ['MP_DATA_FILE=/data/mailpit.db']);
  assert.deepEqual(summarizeImageConfig({}).exposedPorts, []);
});
