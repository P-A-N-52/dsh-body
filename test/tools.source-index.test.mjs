import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CONTENT_PACKS,
  EXPECTED_COLUMNS,
  parseCsv,
  validateSourceIndex,
  validateSourceIndexFile,
} from '../tools/validate-source-index.mjs';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

function csvEscape(value) {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function makeRow(overrides = {}) {
  const base = {
    source_id: 'SRC-DOE-2020',
    citekey: 'doe-2020',
    status: 'registered',
    pmid: '12345678',
    doi: '10.1000/test',
    url: 'https://example.org/test',
    title: 'Test title, with comma',
    year: '2020',
    journal: 'J Test',
    cohort_id: 'C-doe-2020-10',
    design: 'crossover',
    population: 'healthy adults, n=10',
    n_total: '10',
    n_per_arm: '10（交叉）',
    n_per_timepoint: 'NA',
    premeal_state: 'fasted',
    stimulus: 'water 240 mL',
    measurement: 'MRI volume',
    data_access: 'free_fulltext',
    retrieval_status: 'fulltext_read',
    locator: 'Table 1 "Summary"',
    note_path: 'organs/human-organs/stomach/references/notes/doe-2020.md',
    use_status: 'development',
    blinding: 'results_seen',
    screened_on: '2026-12-01',
    screening_note: 'ok',
  };
  return { ...base, ...overrides };
}

function buildCsv(rows) {
  const header = EXPECTED_COLUMNS.join(',');
  const lines = rows.map((row) => EXPECTED_COLUMNS.map((col) => csvEscape(row[col])).join(','));
  return `${header}\n${lines.join('\n')}\n`;
}

function makeTempRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-source-idx-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'organs/human-organs/stomach/references/notes'), { recursive: true });
  writeFileSync(join(dir, 'organs/human-organs/stomach/references/notes/doe-2020.md'), '# doe-2020\n');
  return dir;
}

test('parseCsv handles RFC 4180 commas, escaped quotes, and rejects malformed quotes', () => {
  const rows = parseCsv(buildCsv([makeRow()]));
  assert.equal(rows.length, 2);
  assert.equal(rows[1].values.length, 26);
  assert.equal(rows[1].values[6], 'Test title, with comma');
  assert.equal(rows[1].values[20], 'Table 1 "Summary"');

  assert.throws(() => parseCsv('a,b\n"unclosed,2\n'), /unclosed quoted field/);
  assert.throws(() => parseCsv('a,b\n"foo"bar,2\n'), /unexpected character/);
});

test('validateSourceIndex rejects structural, uniqueness, enum, cross-column, and format errors', (t) => {
  const root = makeTempRepo(t);

  // Wrong column count
  const badCols = validateSourceIndex({
    csvText: `${EXPECTED_COLUMNS.join(',')}\nSRC-A-2020,a-2020\n`,
    repoRoot: root,
    checkParameterSources: false,
  });
  assert.equal(badCols.ok, false);
  assert.equal(badCols.errors[0].code, 'COLUMN_COUNT_MISMATCH');

  // Duplicate source_id, invalid enum, results_seen + independent, registered + NA, citekey mismatch, bad note path
  const badRows = validateSourceIndex({
    csvText: buildCsv([
      makeRow({ source_id: 'SRC-DOE-2020', citekey: 'doe-2020' }),
      makeRow({
        source_id: 'SRC-DOE-2020',
        citekey: 'other-2021',
        status: 'registered',
        note_path: 'NA',
        use_status: 'independent',
        blinding: 'results_seen',
        data_access: 'abstract_only',
        retrieval_status: 'fulltext_read',
      }),
      makeRow({
        source_id: 'SRC-BAD-2022',
        citekey: 'bad-2022',
        status: 'candidate',
        use_status: 'bogus_use',
        note_path: '../../../dsh-body-nsfw/notes/bad-2022.md（说明）',
      }),
      makeRow({
        source_id: 'SRC-MISMATCH-2023',
        citekey: 'mismatch-2023',
        note_path: 'organs/human-organs/stomach/references/notes/doe-2020.md',
      }),
    ]),
    repoRoot: root,
    checkParameterSources: false,
  });
  const codes = new Set(badRows.errors.map((e) => e.code));
  assert.ok(codes.has('DUPLICATE_SOURCE_ID'));
  assert.ok(codes.has('BLINDING_CONFLICT'));
  assert.ok(codes.has('RETRIEVAL_ACCESS_CONFLICT'));
  assert.ok(codes.has('MISSING_NOTE_PATH_FOR_REGISTERED'));
  assert.ok(codes.has('INVALID_ENUM'));
  assert.ok(codes.has('INVALID_NOTE_PATH_FORMAT'));
  assert.ok(codes.has('NOTE_PATH_CITEKEY_MISMATCH'));
});

test('validateSourceIndex distinguishes missing content pack from missing in-repo path, broken symlink, and missing pack note', (t) => {
  const root = makeTempRepo(t);
  const packRow = makeRow({
    source_id: 'SRC-NSFW-2021',
    citekey: 'nsfw-2021',
    note_path: 'organs/human-organs/sexual-response/references/notes/nsfw-2021.md',
  });
  const missingInRepoRow = makeRow({
    source_id: 'SRC-TYPO-2022',
    citekey: 'typo-2022',
    note_path: 'organs/human-organs/stomach-typo/references/notes/typo-2022.md',
  });

  // 1. Bare repo without content pack installed:
  //    - pack note emits warning MISSING_CONTENT_PACK (not an error)
  //    - in-repo typo path emits error MISSING_IN_REPO_NOTE
  const bareMixed = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow, missingInRepoRow]),
    repoRoot: root,
    checkParameterSources: false,
  });
  assert.equal(bareMixed.ok, false);
  assert.deepEqual(bareMixed.errors.map((e) => e.code), ['MISSING_IN_REPO_NOTE']);
  assert.deepEqual(bareMixed.warnings.map((w) => w.code), ['MISSING_CONTENT_PACK']);

  // 2. Bare repo with valid in-repo rows + pack row -> ok with warning; requirePacks -> error
  const packOnly = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    checkParameterSources: false,
  });
  assert.equal(packOnly.ok, true);
  assert.equal(packOnly.warnings[0].code, 'MISSING_CONTENT_PACK');
  assert.equal(packOnly.warnings[0].packId, CONTENT_PACKS[0].id);

  const packRequired = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    requirePacks: true,
    checkParameterSources: false,
  });
  assert.equal(packRequired.ok, false);
  assert.equal(packRequired.errors[0].code, 'MISSING_CONTENT_PACK');

  // 3. Explicit packDir: missing note inside pack -> MISSING_PACK_NOTE; present note -> ok with 0 warnings
  const packRepo = mkdtempSync(join(tmpdir(), 'dsh-pack-'));
  t.after(() => rmSync(packRepo, { recursive: true, force: true }));
  const missingInPack = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    packDirs: { 'dsh-body-nsfw': packRepo },
    requirePacks: true,
    checkParameterSources: false,
  });
  assert.equal(missingInPack.ok, false);
  assert.equal(missingInPack.errors[0].code, 'MISSING_PACK_NOTE');

  const packNoteAbs = join(packRepo, 'organs/human-organs/sexual-response/references/notes/nsfw-2021.md');
  mkdirSync(dirname(packNoteAbs), { recursive: true });
  writeFileSync(packNoteAbs, '# nsfw-2021\n');
  const validWithPackDir = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    packDirs: { 'dsh-body-nsfw': packRepo },
    requirePacks: true,
    checkParameterSources: false,
  });
  assert.equal(validWithPackDir.ok, true);
  assert.equal(validWithPackDir.warnings.length, 0);

  // 4. Broken symlink at mountDir -> BROKEN_PACK_SYMLINK; valid symlink -> ok
  const mountPoint = join(root, 'organs/human-organs/sexual-response');
  mkdirSync(dirname(mountPoint), { recursive: true });
  symlinkSync(join(packRepo, 'nonexistent-target'), mountPoint);
  const brokenLink = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    checkParameterSources: false,
  });
  assert.equal(brokenLink.ok, false);
  assert.equal(brokenLink.errors[0].code, 'BROKEN_PACK_SYMLINK');

  rmSync(mountPoint, { recursive: true, force: true });
  symlinkSync(join(packRepo, 'organs/human-organs/sexual-response'), mountPoint);
  const validMount = validateSourceIndex({
    csvText: buildCsv([makeRow(), packRow]),
    repoRoot: root,
    requirePacks: true,
    checkParameterSources: false,
  });
  assert.equal(validMount.ok, true);
  assert.equal(validMount.warnings.length, 0);
});

test('validateSourceIndex detects unregistered parameter sources', (t) => {
  const root = makeTempRepo(t);
  writeFileSync(
    join(root, 'organs/human-organs/stomach/test.parameters.json'),
    JSON.stringify({
      schemaVersion: 1,
      owner: 'test',
      parameters: [
        { id: 'test.registered', unit: '1', value: 1, status: 'prior', source: 'SRC-DOE-2020' },
        { id: 'test.missing', unit: '1', value: 2, status: 'prior', source: 'SRC-UNKNOWN-1999' },
      ],
    }),
  );
  const result = validateSourceIndex({
    csvText: buildCsv([makeRow()]),
    repoRoot: root,
    checkParameterSources: true,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'UNREGISTERED_PARAMETER_SOURCE');
  assert.equal(result.errors[0].sourceId, 'SRC-UNKNOWN-1999');
});

test('repository source-index.csv passes continuous validation (columns, enums, unique IDs, paths, parameter sources)', () => {
  const csvPath = join(repoRoot, 'organs/human-organs/references/source-index.csv');
  const report = validateSourceIndexFile({ csvPath, repoRoot, env: {} });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.ok(report.rowCount >= 132);
  // In a bare repo without mounted dsh-body-nsfw, pack entries emit MISSING_CONTENT_PACK warnings;
  // when mounted, warnings drop to 0. Either way 0 errors.
  for (const warning of report.warnings) {
    assert.equal(warning.code, 'MISSING_CONTENT_PACK');
    assert.equal(warning.packId, 'dsh-body-nsfw');
  }

  const cliOut = execFileSync(process.execPath, [join(repoRoot, 'tools/validate-source-index.mjs')], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, DSH_BODY_NSFW_REPO: '' },
  });
  assert.match(cliOut, /0 error\(s\)/);
});
