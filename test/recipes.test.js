// Tests for web/lib/recipes.mjs — validation, port suggestions and storage.
// Storage tests run against a temporary ARTEMIS_HOME, never ~/.artemis.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_RESERVED, MISSION_CONTROL_PORT, RecipeError, defaultConnectionStrings, deleteRecipe, loadRecipes,
  readRecipe, recipesDir, slugifyId, suggestLocalPort, titleFromId, usedLocalPorts, validateRecipe, writeRecipe,
} from '../web/lib/recipes.mjs';

const mailpit = () => ({
  schema: 1,
  id: 'mailpit',
  name: 'Mailpit',
  image: 'axllent/mailpit:latest',
  ports: [{ containerPort: 1025, local: 1025 }, { containerPort: 8025, local: 8025 }],
});

test('validateRecipe: accepts a minimal recipe and fills defaults', () => {
  const { ok, errors, recipe } = validateRecipe(mailpit());
  assert.deepEqual(errors, []);
  assert.equal(ok, true);
  assert.deepEqual(recipe.ports.map(p => p.name), ['p1025', 'p8025']);
  assert.deepEqual(recipe.env, []);
  assert.equal(recipe.pvc, null);
  assert.deepEqual(recipe.connectionStrings, ['localhost:1025', 'http://localhost:8025']);
});

test('validateRecipe: rejects bad ids, built-in ids, images and ports', () => {
  const cases = [
    [{ id: 'Bad_Id' }, /id must be/],
    [{ id: '-dash' }, /id must be/],
    [{ id: 'x'.repeat(41) }, /id must be/],
    [{ id: 'postgres' }, /built-in service/],
    [{ image: 'NOT VALID' }, /valid image reference/],
    [{ schema: 2 }, /schema must be 1/],
    [{ ports: [] }, /1–10 ports/],
    [{ ports: [{ containerPort: 0, local: 1 }] }, /containerPort must be/],
    [{ ports: [{ containerPort: 80, local: MISSION_CONTROL_PORT }] }, /reserved for Mission Control/],
    [{ ports: [{ containerPort: 80, local: 10080 }, { containerPort: 80, local: 10081 }] }, /listed twice/],
    [{ ports: [{ containerPort: 80, local: 10080, name: 'Has_Caps' }] }, /name must be/],
    [{ pvc: { size: '1GB', mountPath: '/data' } }, /pvc.size/],
    [{ pvc: { size: '1Gi', mountPath: 'data' } }, /absolute path/],
    [{ env: [{ name: '1BAD', value: 'x' }] }, /valid variable name/],
    [{ source: { url: 'http://insecure.example' } }, /https URL/],
    [{ digest: 'sha256:nope' }, /digest/],
  ];
  for (const [patch, pattern] of cases) {
    const { ok, errors } = validateRecipe({ ...mailpit(), ...patch });
    assert.equal(ok, false, `expected ${JSON.stringify(patch)} to fail`);
    assert.match(errors.join('\n'), pattern);
  }
  assert.equal(validateRecipe(null).ok, false);
  assert.equal(validateRecipe([]).ok, false);
});

test('validateRecipe: local-port clashes are warnings, not errors', () => {
  const { ok, warnings } = validateRecipe(
    { ...mailpit(), ports: [{ containerPort: 3000, local: 3000 }] },
    { otherRecipes: [{ id: 'other', ports: [{ local: 3000 }] }] },
  );
  assert.equal(ok, true);
  assert.equal(warnings.length, 2); // Grafana + the other recipe
});

test('suggestLocalPort: keeps free ports, moves taken and privileged ones', () => {
  assert.equal(suggestLocalPort(8025, []), 8025);
  assert.equal(suggestLocalPort(3000, BUILTIN_RESERVED.localPorts), 13000);
  assert.equal(suggestLocalPort(80, []), 10080);
  assert.equal(suggestLocalPort(4000, []), 14000);
  assert.equal(suggestLocalPort(60000, [60000]), 20000);
});

test('slugifyId / titleFromId', () => {
  assert.equal(slugifyId('axllent/mailpit'), 'mailpit');
  assert.equal(slugifyId('library/My_Image:1.0'), 'my-image');
  assert.equal(titleFromId('my-app'), 'My App');
});

test('defaultConnectionStrings: http for well-known web ports', () => {
  assert.deepEqual(
    defaultConnectionStrings([{ containerPort: 5432, local: 15432 }, { containerPort: 80, local: 10080 }]),
    ['localhost:15432', 'http://localhost:10080'],
  );
});

// ── Storage ──────────────────────────────────────────────────────────────────

let home;
before(() => {
  home = mkdtempSync(join(tmpdir(), 'artemis-test-'));
  process.env.ARTEMIS_HOME = home;
});
after(() => {
  delete process.env.ARTEMIS_HOME;
  rmSync(home, { recursive: true, force: true });
});

test('storage: write, read, list, refuse duplicates, delete', () => {
  assert.equal(recipesDir(), join(home, 'recipes'));
  assert.deepEqual(loadRecipes().recipes, []);

  const { recipe, file } = writeRecipe(mailpit());
  assert.equal(file, join(home, 'recipes', 'mailpit.json'));
  assert.deepEqual(readRecipe('mailpit'), recipe);
  assert.deepEqual(loadRecipes().recipes.map(r => r.id), ['mailpit']);
  assert.ok(usedLocalPorts().has(8025));

  assert.throws(() => writeRecipe(mailpit()), (err) => err instanceof RecipeError && err.code === 'exists');
  writeRecipe({ ...mailpit(), name: 'Mailpit 2' }, { overwrite: true });
  assert.equal(readRecipe('mailpit').name, 'Mailpit 2');

  assert.equal(deleteRecipe('mailpit'), true);
  assert.equal(deleteRecipe('mailpit'), false);
  assert.equal(readRecipe('mailpit'), null);
});

test('storage: invalid files are reported, not loaded', () => {
  const dir = join(home, 'recipes');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'broken.json'), '{ not json');
  writeFileSync(join(dir, 'renamed.json'), JSON.stringify(mailpit())); // id ≠ file name
  const { recipes, invalid } = loadRecipes();
  assert.deepEqual(recipes, []);
  assert.equal(invalid.length, 2);
  rmSync(dir, { recursive: true, force: true });
});

test('storage: ids that could escape the folder are refused', () => {
  for (const id of ['../secret', '..\\secret', 'a/b', '']) {
    assert.throws(() => readRecipe(id), RecipeError);
    assert.throws(() => deleteRecipe(id), RecipeError);
  }
});
