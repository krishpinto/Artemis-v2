// Tests for how recipes plug into the existing catalog, manifests and port-forwarding.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SERVICE_CATALOG } from '../src/services/catalog.js';
import { BUILTIN_FORWARDS, getForwards } from '../src/services/forwards.js';
import { recipeToService } from '../src/services/registry.js';
import { makeDeployment, makeService } from '../src/k8s/manifests.js';
import { BUILTIN_RESERVED, validateRecipe } from '../web/lib/recipes.mjs';

const { recipe } = validateRecipe({
  schema: 1,
  id: 'mailpit',
  name: 'Mailpit',
  image: 'axllent/mailpit:latest',
  ports: [{ containerPort: 1025, local: 1025 }, { containerPort: 8025, local: 18025 }],
  env: [{ name: 'MP_MAX_MESSAGES', value: '5000' }],
  pvc: { size: '1Gi', mountPath: '/data' },
});
const service = recipeToService(recipe);

test('built-in lists stay in sync (same check as build.js)', () => {
  const ids = SERVICE_CATALOG.map(s => s.id).sort();
  assert.deepEqual(Object.keys(BUILTIN_FORWARDS).sort(), ids);
  assert.deepEqual([...BUILTIN_RESERVED.ids].sort(), ids);
  assert.deepEqual(
    Object.values(BUILTIN_FORWARDS).flat().map(f => f.local).sort(),
    [...BUILTIN_RESERVED.localPorts].sort(),
  );
});

test('recipeToService produces a custom catalog entry', () => {
  assert.equal(service.custom, true);
  assert.equal(service.image, 'axllent/mailpit:latest');
  assert.deepEqual(service.pvc, { size: '1Gi', mountPath: '/data' });
});

test('makeService: recipes get no nodePort; built-ins keep theirs', () => {
  const svc = makeService(service);
  assert.equal(svc.metadata.name, 'artemis-mailpit-svc');
  assert.deepEqual(svc.spec.ports.map(p => p.name), ['p1025', 'p8025']);
  assert.ok(svc.spec.ports.every(p => !('nodePort' in p)));

  const pg = makeService(SERVICE_CATALOG.find(s => s.id === 'postgres'));
  assert.equal(pg.spec.ports[0].nodePort, 30432);
});

test('makeDeployment: recipe env, ports and volume flow through', () => {
  const container = makeDeployment(service).spec.template.spec.containers[0];
  assert.equal(container.image, 'axllent/mailpit:latest');
  assert.deepEqual(container.ports, [{ containerPort: 1025 }, { containerPort: 8025 }]);
  assert.deepEqual(container.env, [{ name: 'MP_MAX_MESSAGES', value: '5000' }]);
  assert.deepEqual(container.volumeMounts, [{ name: 'data', mountPath: '/data' }]);
});

test('getForwards: built-ins use the standard map, recipes their own local ports', () => {
  assert.deepEqual(getForwards(SERVICE_CATALOG.find(s => s.id === 'rabbitmq')), [
    { local: 5672, remote: 5672 }, { local: 15672, remote: 15672 },
  ]);
  assert.deepEqual(getForwards(service), [{ local: 1025, remote: 1025 }, { local: 18025, remote: 8025 }]);
});
