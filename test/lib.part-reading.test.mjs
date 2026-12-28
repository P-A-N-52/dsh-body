import test from 'node:test';
import assert from 'node:assert/strict';

import {
  requireFiniteNonNegative,
  readOptionalPartNonNegative,
  readLooseObjectNonNegative,
  readNullablePartNonNegative,
  readNullablePartUnitFinite,
  readDirectNonNegative,
  readDirectNonNegativeSplit,
  readDirectOptionalNonNegativeSplit,
  readDirectInvalidNonNegative,
  readThermoregulationCore,
  readBodyFluidDualDrive,
} from '../lib/part-reading.js';
import {
  appliedFeverOffsetC,
  appliedLutealOffsetC,
  appliedThermalOffsetsC,
  nonnegativeFeverOffsetC,
} from '../lib/thermoregulation-fever.ts';

function trackGets(target) {
  const accessed = [];
  const proxy = new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'string') accessed.push(prop);
      return Reflect.get(obj, prop, receiver);
    },
  });
  return { proxy, accessed };
}

test('requireFiniteNonNegative preserves 0 and -0 and formats optional prefix', () => {
  assert.equal(requireFiniteNonNegative(0, 'x.y'), 0);
  assert.ok(Object.is(requireFiniteNonNegative(-0, 'x.y', 'organ'), -0));
  assert.equal(requireFiniteNonNegative(12.5, 'x.y', 'organ'), 12.5);
  for (const bad of [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, -0.001, '1']) {
    assert.throws(
      () => requireFiniteNonNegative(bad, 'x.y'),
      (e) => e instanceof Error && e.message === 'x.y must be a finite non-negative number',
    );
    assert.throws(
      () => requireFiniteNonNegative(bad, 'x.y', 'organ'),
      (e) => e instanceof Error && e.message === 'organ: x.y must be a finite non-negative number',
    );
  }
});

test('readOptionalPartNonNegative (A-opt / U1) rejects null, primitives and arrays while allowing missing field fallback', () => {
  assert.equal(readOptionalPartNonNegative(undefined, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), 2500);
  assert.equal(readOptionalPartNonNegative({}, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), 2500);
  assert.equal(readOptionalPartNonNegative({ plasmaVolumeMl: undefined }, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), 2500);
  assert.equal(readOptionalPartNonNegative({ plasmaVolumeMl: 0 }, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), 0);
  assert.ok(Object.is(readOptionalPartNonNegative({ plasmaVolumeMl: -0 }, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), -0));

  for (const badPart of [null, 42, 'x', true, []]) {
    assert.throws(
      () => readOptionalPartNonNegative(badPart, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'),
      (e) => e instanceof Error && e.message === 'heart: bodyFluid must be an object',
    );
  }
  for (const badVal of [null, Number.NaN, Number.POSITIVE_INFINITY, -1, '2500']) {
    assert.throws(
      () => readOptionalPartNonNegative({ plasmaVolumeMl: badVal }, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'),
      (e) => e instanceof Error && e.message === 'heart: bodyFluid.plasmaVolumeMl must be a finite non-negative number',
    );
  }

  const { proxy, accessed } = trackGets({ plasmaVolumeMl: 2800, waterVolumeMl: 42000 });
  assert.equal(readOptionalPartNonNegative(proxy, 'bodyFluid', 'plasmaVolumeMl', 2500, 'heart'), 2800);
  assert.deepEqual(accessed, ['plasmaVolumeMl']);
});

test('readLooseObjectNonNegative (B-req / U2) rejects null/primitives with object error and lets arrays fall through to field error', () => {
  assert.equal(readLooseObjectNonNegative(undefined, 'blood', 'gfrMlMin', 'kidney'), undefined);
  assert.equal(readLooseObjectNonNegative({ gfrMlMin: 120 }, 'blood', 'gfrMlMin', 'kidney'), 120);
  assert.ok(Object.is(readLooseObjectNonNegative({ gfrMlMin: -0 }, 'blood', 'gfrMlMin', 'kidney'), -0));

  for (const badPart of [null, 42, 'x', false]) {
    assert.throws(
      () => readLooseObjectNonNegative(badPart, 'blood', 'gfrMlMin', 'kidney'),
      (e) => e instanceof Error && e.message === 'kidney: blood must be an object',
    );
  }
  for (const badPart of [[], {}, { gfrMlMin: undefined }, { gfrMlMin: null }, { gfrMlMin: -1 }, { gfrMlMin: Number.NaN }]) {
    assert.throws(
      () => readLooseObjectNonNegative(badPart, 'blood', 'gfrMlMin', 'kidney'),
      (e) => e instanceof Error && e.message === 'kidney: blood.gfrMlMin must be a finite non-negative number',
    );
  }

  const { proxy, accessed } = trackGets({ gfrMlMin: 95, extra: 1 });
  assert.equal(readLooseObjectNonNegative(proxy, 'blood', 'gfrMlMin', 'kidney'), 95);
  assert.deepEqual(accessed, ['gfrMlMin']);
});

test('readNullablePartNonNegative (C-noarr / U4) treats null as absent, rejects primitives, and falls arrays through to field error', () => {
  assert.equal(readNullablePartNonNegative(undefined, 'duodenum', 'nutrientExposure'), undefined);
  assert.equal(readNullablePartNonNegative(null, 'duodenum', 'nutrientExposure'), undefined);
  assert.equal(readNullablePartNonNegative({ nutrientExposure: 0.4 }, 'duodenum', 'nutrientExposure'), 0.4);
  assert.equal(readNullablePartNonNegative({ cycleDay: 5 }, 'ovaries', 'cycleDay', 'uterus'), 5);

  for (const badPart of [42, 'x', true]) {
    assert.throws(
      () => readNullablePartNonNegative(badPart, 'duodenum', 'nutrientExposure'),
      (e) => e instanceof Error && e.message === 'duodenum must be an object',
    );
    assert.throws(
      () => readNullablePartNonNegative(badPart, 'ovaries', 'cycleDay', 'uterus'),
      (e) => e instanceof Error && e.message === 'uterus: ovaries must be an object',
    );
  }
  for (const badPart of [[], {}, { nutrientExposure: null }, { nutrientExposure: -0.1 }, { nutrientExposure: Number.NaN }]) {
    assert.throws(
      () => readNullablePartNonNegative(badPart, 'duodenum', 'nutrientExposure'),
      (e) => e instanceof Error && e.message === 'duodenum.nutrientExposure must be a finite non-negative number',
    );
  }
});

test('readNullablePartUnitFinite (C-noarr unit clamp / U5) treats null as 0 and clamps finite numbers into [0, 1]', () => {
  assert.equal(readNullablePartUnitFinite(undefined, 'bodyFluid', 'waterDeficit'), 0);
  assert.equal(readNullablePartUnitFinite(null, 'bodyFluid', 'waterDeficit'), 0);
  assert.equal(readNullablePartUnitFinite({ waterDeficit: -5 }, 'bodyFluid', 'waterDeficit'), 0);
  assert.equal(readNullablePartUnitFinite({ waterDeficit: 0.35 }, 'bodyFluid', 'waterDeficit'), 0.35);
  assert.equal(readNullablePartUnitFinite({ waterDeficit: 2.5 }, 'bodyFluid', 'waterDeficit'), 1);

  for (const badPart of [5, 'x', false]) {
    assert.throws(
      () => readNullablePartUnitFinite(badPart, 'bodyFluid', 'waterDeficit'),
      (e) => e instanceof Error && e.message === 'bodyFluid must be an object',
    );
  }
  for (const badPart of [[], {}, { waterDeficit: null }, { waterDeficit: Number.NaN }, { waterDeficit: Number.POSITIVE_INFINITY }]) {
    assert.throws(
      () => readNullablePartUnitFinite(badPart, 'bodyFluid', 'waterDeficit'),
      (e) => e instanceof Error && e.message === 'bodyFluid.waterDeficit must be a finite number',
    );
  }
});

test('readDirectNonNegative (D1-req / U6) surfaces bare TypeError on null and preserves single-stage error wording', () => {
  assert.equal(readDirectNonNegative(undefined, 'glucose', 'concentrationMgDl', 'liver'), undefined);
  assert.equal(readDirectNonNegative({ concentrationMgDl: 95 }, 'glucose', 'concentrationMgDl', 'liver'), 95);
  assert.throws(
    () => readDirectNonNegative(null, 'glucose', 'concentrationMgDl', 'liver'),
    (e) => e instanceof TypeError,
  );
  for (const badPart of [42, [], {}, { concentrationMgDl: -1 }, { concentrationMgDl: Number.NaN }]) {
    assert.throws(
      () => readDirectNonNegative(badPart, 'glucose', 'concentrationMgDl', 'liver'),
      (e) => e instanceof Error && e.message === 'liver: glucose.concentrationMgDl must be a finite non-negative number',
    );
  }
});

test('readDirectNonNegativeSplit and readDirectOptionalNonNegativeSplit (D1 / U7a & U7b) keep split finite/negative errors and bare TypeError', () => {
  assert.equal(readDirectNonNegativeSplit(undefined, 'heart', 'cardiacOutputMlMin', 'blood'), undefined);
  assert.equal(readDirectNonNegativeSplit({ cardiacOutputMlMin: 5000 }, 'heart', 'cardiacOutputMlMin', 'blood'), 5000);
  assert.throws(
    () => readDirectNonNegativeSplit(null, 'heart', 'cardiacOutputMlMin', 'blood'),
    (e) => e instanceof TypeError,
  );
  for (const badPart of [42, [], {}, { cardiacOutputMlMin: null }, { cardiacOutputMlMin: Number.NaN }]) {
    assert.throws(
      () => readDirectNonNegativeSplit(badPart, 'heart', 'cardiacOutputMlMin', 'blood'),
      (e) => e instanceof Error && e.message === 'blood: heart.cardiacOutputMlMin must be a finite number',
    );
  }
  assert.throws(
    () => readDirectNonNegativeSplit({ cardiacOutputMlMin: -1 }, 'heart', 'cardiacOutputMlMin', 'blood'),
    (e) => e instanceof Error && e.message === 'blood: heart.cardiacOutputMlMin must not be negative',
  );

  assert.equal(readDirectOptionalNonNegativeSplit(undefined, 'autonomic', 'parasympatheticMm', 20, 'heart'), 20);
  assert.equal(readDirectOptionalNonNegativeSplit({}, 'autonomic', 'parasympatheticMm', 20, 'heart'), 20);
  assert.equal(readDirectOptionalNonNegativeSplit([], 'autonomic', 'parasympatheticMm', 20, 'heart'), 20);
  assert.equal(readDirectOptionalNonNegativeSplit({ parasympatheticMm: 0 }, 'autonomic', 'parasympatheticMm', 20, 'heart'), 0);
  assert.throws(
    () => readDirectOptionalNonNegativeSplit(null, 'autonomic', 'parasympatheticMm', 20, 'heart'),
    (e) => e instanceof TypeError,
  );
  assert.throws(
    () => readDirectOptionalNonNegativeSplit({ parasympatheticMm: null }, 'autonomic', 'parasympatheticMm', 20, 'heart'),
    (e) => e instanceof Error && e.message === 'heart: autonomic.parasympatheticMm must be a finite number',
  );
  assert.throws(
    () => readDirectOptionalNonNegativeSplit({ parasympatheticMm: -0.1 }, 'autonomic', 'parasympatheticMm', 20, 'heart'),
    (e) => e instanceof Error && e.message === 'heart: autonomic.parasympatheticMm must not be negative',
  );
});

test('readDirectInvalidNonNegative (D1 invalid / U11) matches invalid wording and bare TypeError on null', () => {
  assert.equal(readDirectInvalidNonNegative(undefined, 'pituitary', 'acthPgMl', 'adrenal'), undefined);
  assert.equal(readDirectInvalidNonNegative({ acthPgMl: 25 }, 'pituitary', 'acthPgMl', 'adrenal'), 25);
  assert.throws(
    () => readDirectInvalidNonNegative(null, 'pituitary', 'acthPgMl', 'adrenal'),
    (e) => e instanceof TypeError,
  );
  assert.throws(
    () => readDirectInvalidNonNegative({ acthPgMl: -5 }, 'pituitary', 'acthPgMl', 'adrenal'),
    (e) => e instanceof Error && e.message === 'adrenal: invalid pituitary.acthPgMl: -5',
  );
  assert.throws(
    () => readDirectInvalidNonNegative({}, 'pituitary', 'acthPgMl', 'adrenal'),
    (e) => e instanceof Error && e.message === 'adrenal: invalid pituitary.acthPgMl: undefined',
  );
});

test('readThermoregulationCore (D2 / U9) avoids bare TypeError via optional chaining and softens setpointC', () => {
  assert.equal(readThermoregulationCore(undefined, 37, 'lungsVentilation'), undefined);
  assert.deepEqual(
    readThermoregulationCore({ coreTemperatureC: 37.5, setpointC: 36.8 }, 37, 'skin'),
    { coreTemperatureC: 37.5, setpointC: 36.8 },
  );
  assert.deepEqual(
    readThermoregulationCore({ coreTemperatureC: -1, setpointC: Number.NaN }, 37, 'skin'),
    { coreTemperatureC: -1, setpointC: 37 },
  );
  for (const badPart of [null, 42, 'x', [], {}, { coreTemperatureC: Number.NaN }]) {
    assert.throws(
      () => readThermoregulationCore(badPart, 37, 'lungsVentilation'),
      (e) => e instanceof Error && !(e instanceof TypeError)
        && e.message === 'lungsVentilation: thermoregulation.coreTemperatureC must be a finite number',
    );
  }
  const { proxy, accessed } = trackGets({ coreTemperatureC: 37.2, setpointC: 37, unrelated: 99 });
  readThermoregulationCore(proxy, 37, 'skin');
  assert.deepEqual(accessed, ['coreTemperatureC', 'setpointC']);
});

test('readBodyFluidDualDrive (C3 probe / U10) skips plasmaVolumeMl when legacy bodyFluid lacks osmolality probe', () => {
  assert.equal(readBodyFluidDualDrive(undefined, 'hypothalamusAdh'), undefined);
  assert.equal(readBodyFluidDualDrive(null, 'hypothalamusAdh'), undefined);

  const legacy = trackGets({ waterDeficit: 0.2, plasmaVolumeMl: -999 });
  assert.equal(readBodyFluidDualDrive(legacy.proxy, 'hypothalamusAdh'), undefined);
  assert.deepEqual(legacy.accessed, ['plasmaOsmolalityMOsmKg']);

  const modern = trackGets({ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: 3000, extra: 1 });
  assert.deepEqual(readBodyFluidDualDrive(modern.proxy, 'hypothalamusThirst'), {
    plasmaOsmolalityMOsmKg: 290,
    plasmaVolumeMl: 3000,
  });
  assert.deepEqual(modern.accessed, ['plasmaOsmolalityMOsmKg', 'plasmaVolumeMl']);

  assert.throws(
    () => readBodyFluidDualDrive({ plasmaOsmolalityMOsmKg: -1, plasmaVolumeMl: 3000 }, 'hypothalamusAdh'),
    (e) => e instanceof Error && e.message === 'hypothalamusAdh: bodyFluid.plasmaOsmolalityMOsmKg must be a finite non-negative number',
  );
  assert.throws(
    () => readBodyFluidDualDrive({ plasmaOsmolalityMOsmKg: 290, plasmaVolumeMl: Number.NaN }, 'hypothalamusThirst'),
    (e) => e instanceof Error && e.message === 'hypothalamusThirst: bodyFluid.plasmaVolumeMl must be a finite non-negative number',
  );
});

test('appliedThermalOffsetsC reads thermoregulation published state once in fever-then-luteal order', () => {
  let readCount = 0;
  const accessed = [];
  const io = {
    readPublished(id) {
      assert.equal(id, 'thermoregulation');
      readCount += 1;
      return {
        get feverSetpointOffsetC() {
          accessed.push('feverSetpointOffsetC');
          return 0.6;
        },
        get lutealSetpointOffsetC() {
          accessed.push('lutealSetpointOffsetC');
          return 0.25;
        },
      };
    },
  };
  assert.deepEqual(appliedThermalOffsetsC(io), {
    feverSetpointOffsetC: 0.6,
    lutealSetpointOffsetC: 0.25,
  });
  assert.equal(readCount, 1);
  assert.deepEqual(accessed, ['feverSetpointOffsetC', 'lutealSetpointOffsetC']);
  assert.deepEqual(appliedThermalOffsetsC({}), {
    feverSetpointOffsetC: 0,
    lutealSetpointOffsetC: 0,
  });
  assert.equal(appliedFeverOffsetC(io), 0.6);
  assert.equal(appliedLutealOffsetC(io), 0.25);
  assert.equal(nonnegativeFeverOffsetC(-0.1), 0);
});
