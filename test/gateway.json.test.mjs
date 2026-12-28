import test from 'node:test';
import assert from 'node:assert/strict';
import { assertJsonValue, cloneAndValidateJson } from '../json-safe.js';
import { launch } from '../test-support/harness.mjs';
import { badJsonSource } from '../test-support/models.mjs';

for (const kind of ['bigint', 'nan', 'undefined', 'map']) {
  test(`a module writing ${kind} output fails the round without committing`, async (t) => {
    const app = await launch(t, {
      modules: { 'bad.mjs': badJsonSource({ kind }) },
      scriptTimeoutMs: 1000,
    });

    await app.tick();

    const state = app.state();
    assert.equal(state.snapshot.simulatedSeconds, 0);
    assert.equal(state.activeBatch.attempts, 1);
    assert.match(state.activeBatch.lastError, /JSON-safe|finite number|undefined|plain object or array/);
  });
}

test('cloneAndValidateJson preserves single-read getters, DAG sharing, __proto__ own keys, and post-clone isolation while rejecting invalid JSON values', () => {
  // 1. Getter evaluated strictly once
  let reads = 0;
  const withGetter = {};
  Object.defineProperty(withGetter, 'v', {
    enumerable: true,
    get() {
      reads += 1;
      return reads === 1 ? 42 : new Map();
    },
  });
  assert.deepEqual(cloneAndValidateJson(withGetter, 'part'), { v: 42 });
  assert.equal(reads, 1);

  // 2. Shared non-cyclic DAG references allowed and isolated from post-write mutation
  const shared = { nested: [1, 2] };
  const dag = { a: shared, b: shared };
  const clonedDag = cloneAndValidateJson(dag, 'part');
  assert.deepEqual(clonedDag, { a: { nested: [1, 2] }, b: { nested: [1, 2] } });
  shared.nested.push(999);
  assert.deepEqual(clonedDag.a.nested, [1, 2]);
  assert.deepEqual(clonedDag.b.nested, [1, 2]);

  // 3. __proto__ and special own keys preserved as own data properties without prototype pollution
  const withProto = {};
  Object.defineProperty(withProto, '__proto__', { value: { safe: true }, enumerable: true, writable: true, configurable: true });
  withProto.constructor = 'ok';
  withProto.toString = 'ok2';
  const clonedProto = cloneAndValidateJson(withProto, 'part');
  assert.equal(Object.getPrototypeOf(clonedProto), Object.prototype);
  assert.equal(Object.hasOwn(clonedProto, '__proto__'), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(clonedProto, '__proto__').value, { safe: true });
  assert.equal(clonedProto.constructor, 'ok');
  assert.equal(clonedProto.toString, 'ok2');

  // 4. Rejects cycles, sparse arrays, undefined, non-finite numbers, BigInt, Map/Set, Object.create(null), Proxy, and depth > 64
  const cycle = {};
  cycle.self = cycle;
  assert.throws(() => cloneAndValidateJson(cycle, 'part'), /cycle/);

  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3];
  assert.throws(() => cloneAndValidateJson({ sparse }, 'part'), /hole/);
  assert.throws(() => assertJsonValue({ sparse }, 'part'), /hole/);

  assert.throws(() => cloneAndValidateJson({ x: undefined }, 'part'), /undefined/);
  assert.throws(() => cloneAndValidateJson([undefined], 'part'), /JSON-safe/);
  assert.throws(() => cloneAndValidateJson({ x: Number.NaN }, 'part'), /finite number/);
  assert.throws(() => cloneAndValidateJson({ x: Number.POSITIVE_INFINITY }, 'part'), /finite number/);
  assert.throws(() => cloneAndValidateJson({ x: 1n }, 'part'), /JSON-safe/);
  assert.throws(() => cloneAndValidateJson({ x: new Map() }, 'part'), /plain object or array/);
  assert.throws(() => cloneAndValidateJson({ x: new Set() }, 'part'), /plain object or array/);
  assert.throws(() => cloneAndValidateJson({ x: Object.create(null) }, 'part'), /plain object or array/);
  assert.throws(() => cloneAndValidateJson({ x: new Proxy({ a: 1 }, {}) }, 'part'), /plain object or array/);
  assert.throws(() => assertJsonValue({ x: new Proxy({ a: 1 }, {}) }, 'part'), /plain object or array/);

  let deep = 1;
  for (let i = 0; i <= 65; i += 1) deep = { next: deep };
  assert.throws(() => cloneAndValidateJson(deep, 'part'), /nested too deeply/);
});
