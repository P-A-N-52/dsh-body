import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { listBodies, resolveTarget } from '../src/locate.js';
// Differential reference only: locate.js itself must not import resolveBodySpecs
// (it resolves relative paths against the process cwd); the test harness runs
// from the repo so cwd-dependent behavior never feeds these absolute fixtures.
import { resolveBodySpecs } from '../../../multibody.js';

mkdirSync('/tmp/dsh-body', { recursive: true });
const tmp = mkdtempSync(join('/tmp/dsh-body/', 'locate-test-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function makeDir(...segments) {
  const dir = join(tmp, ...segments);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeBodiesConfig(dir, config) {
  writeFileSync(join(dir, 'bodies.json'), typeof config === 'string' ? config : JSON.stringify(config));
}

function touchState(dir, name = 'body-state.json') {
  writeFileSync(join(dir, name), '{}');
}

// --- fixture tree -----------------------------------------------------------

// basic/: single body, no bodies.json at all.
const basic = makeDir('basic');
touchState(basic);

// invalid/: bodies.json present but not parseable.
const invalid = makeDir('invalid');
touchState(invalid);
writeBodiesConfig(invalid, '{ nope');

// badshape/: valid JSON but structurally invalid bodies map.
const badshape = makeDir('badshape');
touchState(badshape);
writeBodiesConfig(badshape, { bodies: [] });

// valid/: default main inherits root; beta implicit; gamma explicit absolute inside rootDir.
const valid = makeDir('valid');
touchState(valid);
mkdirSync(join(valid, 'extra'), { recursive: true });
touchState(join(valid, 'extra'), 'gamma-state.json');
writeBodiesConfig(valid, {
  default: 'main',
  bodies: {
    main: {},
    beta: {},
    gamma: { statePath: join(valid, 'extra', 'gamma-state.json') },
  },
});

// nodefault/: no default key and no root state file — nothing resolves to the root.
const nodefault = makeDir('nodefault');
writeBodiesConfig(nodefault, { bodies: { a: {}, b: {} } });

// norootdefault/: default set, root state file missing — location still resolves.
const norootdefault = makeDir('norootdefault');
writeBodiesConfig(norootdefault, { default: 'main', bodies: { main: {}, beta: {} } });

// mappedroot/: default main carries an explicit absolute host path under host prefix /host.
const mappedroot = makeDir('mappedroot');
touchState(mappedroot);
writeBodiesConfig(mappedroot, {
  default: 'main',
  bodies: { main: { statePath: '/host/inst/body-state.json' }, beta: {} },
});
const hostdata = makeDir('hostdata');
mkdirSync(join(hostdata, 'inst'), { recursive: true });
touchState(join(hostdata, 'inst'));

// relroot/: relative explicit statePath; hosthome inside rootDir.
const relroot = makeDir('relroot');
touchState(relroot);
writeBodiesConfig(relroot, { default: 'main', bodies: { main: { statePath: 'rel/body-state.json' } } });
const hosthome = makeDir('relroot', 'hosthome');
mkdirSync(join(hosthome, 'rel'), { recursive: true });
touchState(join(hosthome, 'rel'));

// dotdotroot/: relative explicit statePath escaping hostCwd upwards.
const dotdotroot = makeDir('dotdotroot');
touchState(dotdotroot);
writeBodiesConfig(dotdotroot, { default: 'main', bodies: { main: { statePath: '../../escape/body-state.json' } } });

// nonboundroot/: mappings for /foo/bar but the host path is /foo/barista/…
const nonboundroot = makeDir('nonboundroot');
touchState(nonboundroot);
writeBodiesConfig(nonboundroot, { default: 'main', bodies: { main: { statePath: '/foo/barista/body-state.json' } } });
const foodir = makeDir('foo-local');

// unmappedroot/: mappings exist but the host absolute path matches none of them.
const unmappedroot = makeDir('unmappedroot');
touchState(unmappedroot);
writeBodiesConfig(unmappedroot, { default: 'main', bodies: { main: { statePath: '/elsewhere/body-state.json' } } });

// symroot/: bodies/ is a symlink escaping the authorization root.
const symroot = makeDir('symroot');
touchState(symroot);
writeBodiesConfig(symroot, { default: 'main', bodies: { main: {}, beta: {} } });
const outsideBodies = makeDir('outside-bodies');
symlinkSync(outsideBodies, join(symroot, 'bodies'), 'dir');

// symin/: link/ is a symlink staying inside the authorization root.
const symin = makeDir('symin');
touchState(symin);
mkdirSync(join(symin, 'inner'), { recursive: true });
touchState(join(symin, 'inner'));
symlinkSync(join(symin, 'inner'), join(symin, 'link'), 'dir');
writeBodiesConfig(symin, { default: 'main', bodies: { main: { statePath: join(symin, 'link', 'body-state.json') } } });

// shared/: beta explicit statePath is byte-identical to the inherited root path.
const shared = makeDir('shared');
touchState(shared);
writeBodiesConfig(shared, {
  default: 'main',
  bodies: { main: {}, beta: { statePath: join(shared, 'body-state.json') } },
});

// aliased/: real/ and alias→real make two lexical paths canonicalize to one file.
const aliased = makeDir('aliased');
touchState(aliased);
mkdirSync(join(aliased, 'real'), { recursive: true });
symlinkSync(join(aliased, 'real'), join(aliased, 'alias'), 'dir');
writeBodiesConfig(aliased, {
  default: 'main',
  bodies: {
    main: { statePath: join(aliased, 'real', 'state.json') },
    beta: { statePath: join(aliased, 'alias', 'state.json') },
  },
});

// bsymout/: bodies.json itself is a symlink to a file outside the authorization root.
const bsymout = makeDir('bsymout');
touchState(bsymout);
const foreignBodies = join(tmp, 'foreign-bodies.json');
writeFileSync(foreignBodies, JSON.stringify({ default: 'main', bodies: { main: {} } }));
symlinkSync(foreignBodies, join(bsymout, 'bodies.json'));

// bsymin/: bodies.json is a symlink to a file inside the authorization root — allowed.
const bsymin = makeDir('bsymin');
touchState(bsymin);
writeFileSync(join(bsymin, 'real-bodies.json'), JSON.stringify({ default: 'main', bodies: { main: {}, beta: {} } }));
symlinkSync(join(bsymin, 'real-bodies.json'), join(bsymin, 'bodies.json'));

// selfmap/: explicit absolute path outside rootDir, authorized by an explicit self-mapping.
const selfmap = makeDir('selfmap');
touchState(selfmap);
const extraData = makeDir('extra-data');
touchState(extraData, 'state.json');
writeBodiesConfig(selfmap, { default: 'main', bodies: { main: { statePath: join(extraData, 'state.json') } } });

// lmproot/: overlapping mappings, longest prefix wins.
const lmproot = makeDir('lmproot');
touchState(lmproot);
writeBodiesConfig(lmproot, {
  default: 'main',
  bodies: {
    main: { statePath: '/h/sub/deep/state.json' },
    beta: { statePath: '/h/other/state.json' },
  },
});
const l1 = makeDir('l1');
const l2 = makeDir('l2');
mkdirSync(join(l2, 'deep'), { recursive: true });
touchState(join(l2, 'deep'), 'state.json');
mkdirSync(join(l1, 'other'), { recursive: true });
touchState(join(l1, 'other'), 'state.json');

// --- tests ------------------------------------------------------------------

test('listBodies mirrors multibody rules and rejects ambiguous paths', () => {
  const noBodiesFile = { id: 'basic', statePath: join(basic, 'body-state.json') };
  assert.deepEqual(listBodies(noBodiesFile).bodies.map((b) => b.id), ['main']);

  const invalidBodiesJson = { id: 'invalid', statePath: join(invalid, 'body-state.json') };
  assert.equal(listBodies(invalidBodiesJson).ok, false);

  const validInstance = { id: 'valid', statePath: join(valid, 'body-state.json') };
  assert.equal(listBodies(validInstance).bodies.find((b) => b.id === 'beta').statePath, join(valid, 'bodies/beta/body-state.json'));

  const noDefaultNoRoot = { id: 'nodefault', statePath: join(nodefault, 'body-state.json') };
  const mapped = {
    id: 'mapped',
    statePath: join(mappedroot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  assert.equal([listBodies(noDefaultNoRoot).ok, resolveTarget(mapped, 'main').ok].join(), 'true,true');

  const relNoHostCwd = { id: 'rel', statePath: join(relroot, 'body-state.json') };
  const prefixNonBoundary = {
    id: 'nonbound',
    statePath: join(nonboundroot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/foo/bar', localDir: foodir }],
  };
  const unmappedWithMappings = {
    id: 'unmapped',
    statePath: join(unmappedroot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  assert.equal(
    [resolveTarget(relNoHostCwd, 'main').error.kind, resolveTarget(prefixNonBoundary, 'main').error.kind, resolveTarget(unmappedWithMappings, 'main').error.kind].join(),
    'missing-host-cwd,unmapped-host-path,unmapped-host-path',
  );

  const dotdotEscape = { id: 'dotdot', statePath: join(dotdotroot, 'body-state.json'), hostCwd: '/host/cwd' };
  const symlinkOut = { id: 'sym', statePath: join(symroot, 'body-state.json') };
  const sharedStatePath = { id: 'shared', statePath: join(shared, 'body-state.json') };
  assert.equal(
    [resolveTarget(dotdotEscape, 'main').error.kind, resolveTarget(symlinkOut, 'beta').error.kind, listBodies(sharedStatePath).error.kind].join(),
    'escape,symlink-outside,duplicate-state-path',
  );
});

test('missing bodies.json yields single main inheriting the exact registered root', () => {
  const instance = { id: 'basic', statePath: join(basic, 'body-state.json') };
  const result = listBodies(instance);
  assert.equal(result.ok, true);
  assert.deepEqual(result.bodies, [{ id: 'main', statePath: join(basic, 'body-state.json') }]);
  assert.equal(resolveTarget(instance, 'main').statePath, join(basic, 'body-state.json'));
});

test('redundant segments in the registered root are normalized away', () => {
  const instance = { id: 'basic', statePath: join(basic, '.', 'body-state.json') };
  assert.equal(resolveTarget(instance, 'main').statePath, join(basic, 'body-state.json'));
});

test('invalid bodies.json reports invalid-config without silent fallback', () => {
  const instance = { id: 'invalid', statePath: join(invalid, 'body-state.json') };
  assert.equal(listBodies(instance).error.kind, 'invalid-config');
  assert.equal(resolveTarget(instance, 'main').error.kind, 'invalid-config');
});

test('structurally invalid bodies map is a config error, not a fallback', () => {
  const instance = { id: 'badshape', statePath: join(badshape, 'body-state.json') };
  assert.equal(listBodies(instance).error.kind, 'invalid-config');
});

test('implicit and explicit paths mirror resolveBodySpecs layout', () => {
  const instance = { id: 'valid', statePath: join(valid, 'body-state.json') };
  const result = listBodies(instance);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.bodies.map((b) => `${b.id}=${b.statePath}`),
    [
      `main=${join(valid, 'body-state.json')}`,
      `beta=${join(valid, 'bodies/beta/body-state.json')}`,
      `gamma=${join(valid, 'extra', 'gamma-state.json')}`,
    ],
  );
});

test('missing root file still resolves when nothing or something inherits it', () => {
  const noDefault = { id: 'nodefault', statePath: join(nodefault, 'body-state.json') };
  const withDefault = { id: 'norootdefault', statePath: join(norootdefault, 'body-state.json') };
  assert.equal(listBodies(noDefault).ok, true);
  assert.equal(listBodies(withDefault).ok, true);
  assert.equal(resolveTarget(withDefault, 'main').statePath, join(norootdefault, 'body-state.json'));
});

test('unknown body id reports not-found', () => {
  const instance = { id: 'valid', statePath: join(valid, 'body-state.json') };
  const result = resolveTarget(instance, 'ghost');
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'not-found');
});

test('duplicate detection runs even when the target itself is resolvable', () => {
  const instance = { id: 'shared', statePath: join(shared, 'body-state.json') };
  assert.equal(resolveTarget(instance, 'main').error.kind, 'duplicate-state-path');
  assert.equal(resolveTarget(instance, 'beta').error.kind, 'duplicate-state-path');
});

test('duplicate detection compares canonical keys through symlink aliases', () => {
  const instance = { id: 'aliased', statePath: join(aliased, 'body-state.json') };
  assert.equal(listBodies(instance).error.kind, 'duplicate-state-path');
});

test('mapped instances translate host absolute paths by directory-boundary prefix', () => {
  const mapped = {
    id: 'mapped',
    statePath: join(mappedroot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  const main = resolveTarget(mapped, 'main');
  assert.equal(main.ok, true);
  assert.equal(main.statePath, join(hostdata, 'inst', 'body-state.json'));
});

test('implicit non-default bodies stay local even when mappings are present', () => {
  const mapped = {
    id: 'mapped',
    statePath: join(mappedroot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  assert.equal(resolveTarget(mapped, 'beta').statePath, join(mappedroot, 'bodies/beta/body-state.json'));
});

test('overlapping mappings resolve by longest host prefix', () => {
  const instance = {
    id: 'lmp',
    statePath: join(lmproot, 'body-state.json'),
    pathMappings: [
      { hostPrefix: '/h', localDir: l1 },
      { hostPrefix: '/h/sub', localDir: l2 },
    ],
  };
  assert.equal(resolveTarget(instance, 'main').statePath, join(l2, 'deep', 'state.json'));
  assert.equal(resolveTarget(instance, 'beta').statePath, join(l1, 'other', 'state.json'));
});

test('relative explicit statePath resolves against registered hostCwd', () => {
  const instance = {
    id: 'rel',
    statePath: join(relroot, 'body-state.json'),
    hostCwd: hosthome,
  };
  assert.equal(resolveTarget(instance, 'main').statePath, join(hosthome, 'rel', 'body-state.json'));
});

test('relative explicit statePath outside rootDir without coverage is unmapped', () => {
  const outsideCwd = makeDir('outside-cwd');
  const instance = {
    id: 'rel',
    statePath: join(relroot, 'body-state.json'),
    hostCwd: outsideCwd,
  };
  assert.equal(resolveTarget(instance, 'main').error.kind, 'unmapped-host-path');
});

test('relative path that stays inside hostCwd after dotdot segments is accepted', () => {
  const instance = {
    id: 'rel',
    statePath: join(relroot, 'body-state.json'),
    hostCwd: hosthome,
  };
  writeBodiesConfig(relroot, { default: 'main', bodies: { main: { statePath: 'sub/../rel/body-state.json' } } });
  try {
    assert.equal(resolveTarget(instance, 'main').statePath, join(hosthome, 'rel', 'body-state.json'));
  } finally {
    writeBodiesConfig(relroot, { default: 'main', bodies: { main: { statePath: 'rel/body-state.json' } } });
  }
});

test('absolute path outside rootDir needs an explicit mapping, self-mapping allowed', () => {
  const bare = { id: 'selfmap', statePath: join(selfmap, 'body-state.json') };
  assert.equal(resolveTarget(bare, 'main').error.kind, 'unmapped-host-path');
  const withSelfMap = {
    id: 'selfmap',
    statePath: join(selfmap, 'body-state.json'),
    pathMappings: [{ hostPrefix: extraData, localDir: extraData }],
  };
  assert.equal(resolveTarget(withSelfMap, 'main').statePath, join(extraData, 'state.json'));
});

test('empty mappings behave like no mappings for same-host instances', () => {
  const instance = {
    id: 'valid',
    statePath: join(valid, 'body-state.json'),
    pathMappings: [],
  };
  assert.equal(resolveTarget(instance, 'gamma').statePath, join(valid, 'extra', 'gamma-state.json'));
});

test('nonempty mappings do not exempt host absolute paths inside local rootDir', () => {
  const rootLocal = makeDir('rootlocal');
  touchState(rootLocal);
  mkdirSync(join(rootLocal, 'inner'), { recursive: true });
  touchState(join(rootLocal, 'inner'), 'state.json');
  writeBodiesConfig(rootLocal, { default: 'main', bodies: { main: { statePath: join(rootLocal, 'inner', 'state.json') } } });
  const instance = {
    id: 'rootlocal',
    statePath: join(rootLocal, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  assert.equal(resolveTarget(instance, 'main').error.kind, 'unmapped-host-path');
});

test('symlink escaping the authorization root is rejected, staying inside is fine', () => {
  const out = { id: 'sym', statePath: join(symroot, 'body-state.json') };
  assert.equal(listBodies(out).error.kind, 'symlink-outside');
  const inside = { id: 'symin', statePath: join(symin, 'body-state.json') };
  assert.equal(resolveTarget(inside, 'main').ok, true);
  assert.equal(resolveTarget(inside, 'main').statePath, join(symin, 'link', 'body-state.json'));
});

test('bodies.json symlinked outside the root is rejected, inside is read through', () => {
  const out = { id: 'bsymout', statePath: join(bsymout, 'body-state.json') };
  assert.equal(listBodies(out).error.kind, 'symlink-outside');
  const inside = { id: 'bsymin', statePath: join(bsymin, 'body-state.json') };
  const result = listBodies(inside);
  assert.equal(result.ok, true);
  assert.deepEqual(result.bodies.map((b) => b.id), ['main', 'beta']);
});

test('malformed instance registration is a config error', () => {
  assert.equal(listBodies({ id: 'x' }).error.kind, 'invalid-config');
  assert.equal(listBodies({ id: 'x', statePath: 'relative/body-state.json' }).error.kind, 'invalid-config');
  assert.equal(
    listBodies({ id: 'x', statePath: join(basic, 'body-state.json'), pathMappings: [{ hostPrefix: 'rel', localDir: '/abs' }] }).error.kind,
    'invalid-config',
  );
  assert.equal(
    listBodies({ id: 'x', statePath: join(basic, 'body-state.json'), hostCwd: 'rel/cwd' }).error.kind,
    'invalid-config',
  );
});

test('differential: enumeration and absolute layout mirror resolveBodySpecs', () => {
  function specLayout(resolvedStatePath) {
    return resolveBodySpecs({
      resolvedStatePath,
      resolvedPort: 0,
      manifestPath: null,
      nsfw: false,
      nsfwSexual: false,
      nsfwLactation: false,
    }).specs.map((spec) => `${spec.id}=${spec.statePath}`);
  }
  function locateLayout(rootDir) {
    const result = listBodies({ id: 'diff', statePath: join(rootDir, 'body-state.json') });
    assert.equal(result.ok, true);
    return result.bodies.map((body) => `${body.id}=${body.statePath}`);
  }
  assert.deepEqual(locateLayout(basic), specLayout(join(basic, 'body-state.json')));
  assert.deepEqual(locateLayout(valid), specLayout(join(valid, 'body-state.json')));
  assert.deepEqual(locateLayout(nodefault), specLayout(join(nodefault, 'body-state.json')));
  assert.deepEqual(locateLayout(norootdefault), specLayout(join(norootdefault, 'body-state.json')));
});

test('differential: duplicate rejection mirrors resolveBodySpecs on same-machine trees', () => {
  for (const rootDir of [shared, aliased]) {
    const resolvedStatePath = join(rootDir, 'body-state.json');
    assert.throws(
      () => resolveBodySpecs({
        resolvedStatePath,
        resolvedPort: 0,
        manifestPath: null,
        nsfw: false,
        nsfwSexual: false,
        nsfwLactation: false,
      }),
      /share the statePath/,
    );
    assert.equal(listBodies({ id: 'diff', statePath: resolvedStatePath }).error.kind, 'duplicate-state-path');
  }
});

test('relative statePath inside hostCwd translates through mappings', () => {
  const instance = {
    id: 'relmap',
    statePath: join(mappedroot, 'body-state.json'),
    hostCwd: '/host/cwd',
    pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
  };
  writeBodiesConfig(mappedroot, {
    default: 'main',
    bodies: { main: { statePath: 'sub/body-state.json' }, beta: {} },
  });
  try {
    assert.equal(resolveTarget(instance, 'main').statePath, join(hostdata, 'cwd', 'sub', 'body-state.json'));
  } finally {
    writeBodiesConfig(mappedroot, {
      default: 'main',
      bodies: { main: { statePath: '/host/inst/body-state.json' }, beta: {} },
    });
  }
});

test('relative statePath resolving into an unmapped host area is unmapped', () => {
  const instance = {
    id: 'relmap',
    statePath: join(mappedroot, 'body-state.json'),
    hostCwd: '/host/cwd',
    pathMappings: [{ hostPrefix: '/host/inst', localDir: hostdata }],
  };
  writeBodiesConfig(mappedroot, {
    default: 'main',
    bodies: { main: { statePath: 'sub/body-state.json' }, beta: {} },
  });
  try {
    assert.equal(resolveTarget(instance, 'main').error.kind, 'unmapped-host-path');
  } finally {
    writeBodiesConfig(mappedroot, {
      default: 'main',
      bodies: { main: { statePath: '/host/inst/body-state.json' }, beta: {} },
    });
  }
});

test('symlink escaping a mapped localDir is rejected', () => {
  const evilTarget = makeDir('evil-target');
  symlinkSync(evilTarget, join(hostdata, 'evillink'), 'dir');
  writeBodiesConfig(mappedroot, {
    default: 'main',
    bodies: { main: { statePath: '/host/evillink/state.json' }, beta: {} },
  });
  try {
    const instance = {
      id: 'mapped',
      statePath: join(mappedroot, 'body-state.json'),
      pathMappings: [{ hostPrefix: '/host', localDir: hostdata }],
    };
    assert.equal(resolveTarget(instance, 'main').error.kind, 'symlink-outside');
  } finally {
    rmSync(join(hostdata, 'evillink'), { force: true });
    writeBodiesConfig(mappedroot, {
      default: 'main',
      bodies: { main: { statePath: '/host/inst/body-state.json' }, beta: {} },
    });
  }
});

test('a symlinked registered root is its own canonical authorization root', () => {
  const realRoot = makeDir('realroot');
  touchState(realRoot);
  writeBodiesConfig(realRoot, { default: 'main', bodies: { main: {}, beta: {} } });
  const linkRoot = join(tmp, 'linkroot');
  symlinkSync(realRoot, linkRoot, 'dir');
  const instance = { id: 'linkroot', statePath: join(linkRoot, 'body-state.json') };
  const result = listBodies(instance);
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.bodies.map((body) => body.statePath),
    [join(linkRoot, 'body-state.json'), join(linkRoot, 'bodies/beta/body-state.json')],
  );
});

test('dangling bodies.json symlink is a config error, not a silent main fallback', () => {
  // realpath(3) throws ENOENT for dangling links regardless of target direction,
  // so direction is undecidable without a custom resolver: anything unverifiable
  // is invalid-config, while symlink-outside is reserved for proven escapes.
  const dangling = makeDir('dangling');
  touchState(dangling);
  symlinkSync(join(dangling, 'not-there.json'), join(dangling, 'bodies.json'));
  assert.equal(listBodies({ id: 'dangling', statePath: join(dangling, 'body-state.json') }).error.kind, 'invalid-config');

  const danglingOut = makeDir('danglingout');
  touchState(danglingOut);
  symlinkSync(join(tmp, 'never-created.json'), join(danglingOut, 'bodies.json'));
  assert.equal(listBodies({ id: 'danglingout', statePath: join(danglingOut, 'body-state.json') }).error.kind, 'invalid-config');
});

test('resolveTarget error object carries kind and message', () => {
  const instance = { id: 'valid', statePath: join(valid, 'body-state.json') };
  const result = resolveTarget(instance, 'ghost');
  assert.equal(typeof result.error.kind, 'string');
  assert.match(result.error.message, /ghost/);
});

test('a single broken body fails the whole enumeration without partial bodies', () => {
  const mixed = makeDir('mixed');
  touchState(mixed);
  writeBodiesConfig(mixed, {
    default: 'main',
    bodies: { main: {}, beta: { statePath: '/outside-root/state.json' } },
  });
  const result = listBodies({ id: 'mixed', statePath: join(mixed, 'body-state.json') });
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'unmapped-host-path');
  assert.equal(result.bodies, undefined);
});

test('missing rootDir under a symlinked ancestor resolves identically before and after creation', () => {
  // Regression for review F1: the canonical authorization root must come from the
  // same nearest-existing-ancestor realpath resolution as the key side, so a
  // not-yet-created instance tree under a symlinked ancestor is not misjudged and
  // the answer never drifts with whether the directory exists yet.
  const anchorReal = makeDir('anchor-real');
  symlinkSync(anchorReal, join(tmp, 'anchor-link'), 'dir');
  const missingRoot = join(tmp, 'anchor-link', 'missingroot');
  const instance = { id: 'f1', statePath: join(missingRoot, 'body-state.json') };

  const before = listBodies(instance);
  assert.equal(before.ok, true);
  assert.deepEqual(before.bodies, [{ id: 'main', statePath: join(missingRoot, 'body-state.json') }]);

  mkdirSync(missingRoot, { recursive: true });
  try {
    const afterCreation = listBodies(instance);
    assert.equal(afterCreation.ok, true);
    assert.deepEqual(afterCreation.bodies, before.bodies);
  } finally {
    rmSync(missingRoot, { recursive: true, force: true });
  }
});

test('missing mapped localDir under a symlinked ancestor accepts its own tree before and after creation', () => {
  // Regression for review F1 on the mapping side: a not-yet-created localDir whose
  // ancestor is a symlink must authorize exactly the paths under itself.
  const mapAnchorReal = makeDir('map-anchor-real');
  symlinkSync(mapAnchorReal, join(tmp, 'map-anchor-link'), 'dir');
  const missingLocal = join(tmp, 'map-anchor-link', 'missing-local');

  const maproot = makeDir('maproot');
  touchState(maproot);
  writeBodiesConfig(maproot, {
    default: 'main',
    bodies: { main: { statePath: '/host/inst/state.json' } },
  });
  const instance = {
    id: 'f1map',
    statePath: join(maproot, 'body-state.json'),
    pathMappings: [{ hostPrefix: '/host', localDir: missingLocal }],
  };

  const before = resolveTarget(instance, 'main');
  assert.equal(before.ok, true);
  assert.equal(before.statePath, join(missingLocal, 'inst', 'state.json'));

  mkdirSync(missingLocal, { recursive: true });
  try {
    const afterCreation = resolveTarget(instance, 'main');
    assert.equal(afterCreation.ok, true);
    assert.equal(afterCreation.statePath, before.statePath);
  } finally {
    rmSync(missingLocal, { recursive: true, force: true });
  }
});

test('missing tree under a symlinked ancestor still rejects paths escaping the roots', () => {
  // Companion to the F1 regression: loosening the missing-root canonicalization
  // must not drop the real containment guarantee for symlink escapes.
  const escapeAnchorReal = makeDir('escape-anchor-real');
  symlinkSync(escapeAnchorReal, join(tmp, 'escape-anchor-link'), 'dir');
  const missingRoot = join(tmp, 'escape-anchor-link', 'missingroot');
  const evilBodies = makeDir('escape-evil-bodies');
  mkdirSync(missingRoot, { recursive: true });
  try {
    symlinkSync(evilBodies, join(missingRoot, 'bodies'), 'dir');
    writeBodiesConfig(missingRoot, { default: 'main', bodies: { main: {}, beta: {} } });
    const result = listBodies({ id: 'escape', statePath: join(missingRoot, 'body-state.json') });
    assert.equal(result.error.kind, 'symlink-outside');
  } finally {
    rmSync(missingRoot, { recursive: true, force: true });
  }
});

test('rootDir being a regular file is a config error, not a main fallback', () => {
  // The brief admits only ENOENT for the single-body fallback; ENOTDIR means the
  // registration is broken (an impossible statePath), never silently "main".
  const fileParent = join(tmp, 'parent-is-a-file');
  writeFileSync(fileParent, 'x');
  const instance = { id: 'enotdir', statePath: join(fileParent, 'body-state.json') };
  assert.equal(listBodies(instance).error.kind, 'invalid-config');
  assert.equal(resolveTarget(instance, 'main').error.kind, 'invalid-config');
});

test('dangling symlink in an implicit path component is refused', () => {
  // Symmetric canonicalization must not loosen dangling links: a symlink whose
  // target does not exist cannot be canonicalized (realpath(3) ENOENT), so the
  // instance is unverifiable and rejected instead of silently passed through.
  const danglingComponent = makeDir('dangling-component');
  touchState(danglingComponent);
  writeBodiesConfig(danglingComponent, { default: 'main', bodies: { main: {}, beta: {} } });
  symlinkSync(join(danglingComponent, 'missing-target'), join(danglingComponent, 'bodies'), 'dir');
  const result = listBodies({ id: 'dc', statePath: join(danglingComponent, 'body-state.json') });
  assert.equal(result.ok, false);
  assert.equal(result.error.kind, 'invalid-config');
});
