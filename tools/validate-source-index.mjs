import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXPECTED_COLUMNS = Object.freeze([
  'source_id',
  'citekey',
  'status',
  'pmid',
  'doi',
  'url',
  'title',
  'year',
  'journal',
  'cohort_id',
  'design',
  'population',
  'n_total',
  'n_per_arm',
  'n_per_timepoint',
  'premeal_state',
  'stimulus',
  'measurement',
  'data_access',
  'retrieval_status',
  'locator',
  'note_path',
  'use_status',
  'blinding',
  'screened_on',
  'screening_note',
]);

export const CONTENT_PACKS = Object.freeze([
  Object.freeze({
    id: 'dsh-body-nsfw',
    mountDir: 'organs/human-organs/sexual-response',
    envVar: 'DSH_BODY_NSFW_REPO',
    cliFlag: '--nsfw-dir',
  }),
]);

const ENUMS = Object.freeze({
  status: new Set(['registered', 'candidate', 'excluded']),
  data_access: new Set(['abstract_only', 'free_fulltext', 'subscription', 'unknown']),
  retrieval_status: new Set(['abstract_read', 'fulltext_read', 'snippet_only', 'pdf_archived']),
  blinding: new Set(['results_seen', 'methods_seen', 'unopened']),
  use_status: new Set(['development', 'independent', 'exploratory', 'unassigned', 'candidate', 'excluded']),
});

const SOURCE_ID_RE = /^SRC-[A-Z0-9-]+-\d{4}[A-Z]?$/;
const CITEKEY_RE = /^[a-z0-9-]+-\d{4}[a-z]?$/;
const YEAR_RE = /^\d{4}$/;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const NOTE_PATH_PATTERNS = [
  /^organs\/human-organs\/([a-z0-9-]+)\/references\/notes\/([a-z0-9-]+)\.md$/,
  /^organs\/human-compartments\/([a-z0-9-]+)\/references\/notes\/([a-z0-9-]+)\.md$/,
  /^organs\/body-inputs\/references\/notes\/([a-z0-9-]+)\.md$/,
];

function isValidIsoDate(value) {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Parses RFC 4180 CSV text while tracking 1-based record start line numbers.
 * Rejects unclosed quotes and trailing characters after a closing quote.
 */
export function parseCsv(text) {
  if (typeof text !== 'string') throw new TypeError('CSV input must be a string');
  const src = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const rows = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let justClosedQuote = false;
  let line = 1;
  let recordLine = 1;
  let atRecordStart = true;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        if (ch === '\r') {
          if (src[i + 1] === '\n') i += 1;
          field += '\n';
          line += 1;
        } else if (ch === '\n') {
          field += '\n';
          line += 1;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ',') {
        fields.push(field);
        field = '';
        justClosedQuote = false;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        fields.push(field);
        rows.push({ line: recordLine, values: fields });
        fields = [];
        field = '';
        justClosedQuote = false;
        line += 1;
        atRecordStart = true;
        continue;
      }
      throw new Error(`Line ${line}: unexpected character "${ch}" after closing quote`);
    }

    if (atRecordStart) {
      recordLine = line;
      atRecordStart = false;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === '"') {
      throw new Error(`Line ${line}: unescaped quote inside unquoted field`);
    } else if (ch === ',') {
      fields.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      if (fields.length > 0 || field !== '') {
        fields.push(field);
        rows.push({ line: recordLine, values: fields });
      }
      fields = [];
      field = '';
      line += 1;
      atRecordStart = true;
    } else {
      field += ch;
    }
  }

  if (inQuotes) {
    throw new Error(`Line ${recordLine}: unclosed quoted field at end of CSV`);
  }
  if (fields.length > 0 || field !== '' || justClosedQuote) {
    fields.push(field);
    rows.push({ line: recordLine, values: fields });
  }
  return rows;
}

function extractNoteStem(notePath) {
  if (typeof notePath !== 'string' || notePath === '' || /\s/.test(notePath)) return null;
  if (notePath.includes('\\') || notePath.includes('..') || notePath.startsWith('/') || notePath.startsWith('./')) {
    return null;
  }
  for (const pattern of NOTE_PATH_PATTERNS) {
    const match = pattern.exec(notePath);
    if (match) return match[match.length - 1];
  }
  return null;
}

function isRegularFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function collectParameterFiles(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && existsSync(full) && statSync(full).isDirectory())) {
      collectParameterFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.parameters.json')) {
      out.push(full);
    }
  }
  return out;
}

export function validateSourceIndex({
  csvText,
  repoRoot = null,
  packDirs = {},
  requirePacks = false,
  checkParameterSources = true,
  env = process.env,
} = {}) {
  const errors = [];
  const warnings = [];
  const pushError = (code, line, sourceId, message) => {
    errors.push({ code, line, sourceId: sourceId ?? null, message });
  };
  const pushWarning = (code, line, sourceId, message, extra = {}) => {
    warnings.push({ code, line, sourceId: sourceId ?? null, message, ...extra });
  };

  let parsed;
  try {
    parsed = parseCsv(csvText);
  } catch (error) {
    pushError('CSV_PARSE_ERROR', 1, null, error instanceof Error ? error.message : String(error));
    return { ok: false, rowCount: 0, errors, warnings };
  }

  if (parsed.length === 0) {
    pushError('EMPTY_CSV', 1, null, 'source-index.csv is empty');
    return { ok: false, rowCount: 0, errors, warnings };
  }

  const header = parsed[0];
  if (
    header.values.length !== EXPECTED_COLUMNS.length
    || header.values.some((col, index) => col !== EXPECTED_COLUMNS[index])
  ) {
    pushError(
      'INVALID_HEADER',
      header.line,
      null,
      `Expected ${EXPECTED_COLUMNS.length} exact columns (${EXPECTED_COLUMNS.join(',')}), got ${header.values.length}`,
    );
    return { ok: false, rowCount: Math.max(0, parsed.length - 1), errors, warnings };
  }

  const dataRows = parsed.slice(1);
  const seenSourceIds = new Map();
  const seenCitekeys = new Map();
  const registeredSourceIds = new Set();

  for (const row of dataRows) {
    if (row.values.length !== EXPECTED_COLUMNS.length) {
      pushError(
        'COLUMN_COUNT_MISMATCH',
        row.line,
        row.values[0] || null,
        `Expected ${EXPECTED_COLUMNS.length} columns, got ${row.values.length}`,
      );
      continue;
    }

    const record = Object.fromEntries(EXPECTED_COLUMNS.map((col, idx) => [col, row.values[idx]]));
    const sid = record.source_id;

    for (const col of EXPECTED_COLUMNS) {
      if (record[col] === '') {
        pushError('EMPTY_CELL', row.line, sid, `Column "${col}" must not be empty (use NA when unreported)`);
      } else if (record[col].trim() !== record[col]) {
        pushError('UNTRIMMED_CELL', row.line, sid, `Column "${col}" has leading or trailing whitespace`);
      }
    }

    if (!SOURCE_ID_RE.test(sid)) {
      pushError('INVALID_SOURCE_ID', row.line, sid, `Invalid source_id "${sid}"`);
    } else if (seenSourceIds.has(sid)) {
      pushError('DUPLICATE_SOURCE_ID', row.line, sid, `Duplicate source_id "${sid}" (first seen at line ${seenSourceIds.get(sid)})`);
    } else {
      seenSourceIds.set(sid, row.line);
      registeredSourceIds.add(sid);
    }

    if (!CITEKEY_RE.test(record.citekey)) {
      pushError('INVALID_CITEKEY', row.line, sid, `Invalid citekey "${record.citekey}"`);
    } else if (seenCitekeys.has(record.citekey)) {
      pushError('DUPLICATE_CITEKEY', row.line, sid, `Duplicate citekey "${record.citekey}" (first seen at line ${seenCitekeys.get(record.citekey)})`);
    } else {
      seenCitekeys.set(record.citekey, row.line);
    }

    if (!YEAR_RE.test(record.year) || Number(record.year) < 1900 || Number(record.year) > 2100) {
      pushError('INVALID_YEAR', row.line, sid, `Invalid year "${record.year}"`);
    }
    if (!isValidIsoDate(record.screened_on)) {
      pushError('INVALID_DATE', row.line, sid, `Invalid ISO date screened_on "${record.screened_on}"`);
    }

    for (const [col, allowed] of Object.entries(ENUMS)) {
      if (!allowed.has(record[col])) {
        pushError('INVALID_ENUM', row.line, sid, `Invalid ${col} "${record[col]}"`);
      }
    }

    if (record.blinding === 'results_seen' && record.use_status === 'independent') {
      pushError('BLINDING_CONFLICT', row.line, sid, 'results_seen source must not have use_status=independent');
    }
    if (
      record.data_access === 'abstract_only'
      && (record.retrieval_status === 'fulltext_read' || record.retrieval_status === 'pdf_archived')
    ) {
      pushError('RETRIEVAL_ACCESS_CONFLICT', row.line, sid, `data_access=abstract_only conflicts with retrieval_status=${record.retrieval_status}`);
    }

    const notePath = record.note_path;
    if (notePath === 'NA') {
      if (record.status === 'registered') {
        pushError('MISSING_NOTE_PATH_FOR_REGISTERED', row.line, sid, 'status=registered requires a note_path (cannot be NA)');
      }
      continue;
    }

    const stem = extractNoteStem(notePath);
    if (stem === null) {
      pushError('INVALID_NOTE_PATH_FORMAT', row.line, sid, `Invalid note_path format "${notePath}"`);
      continue;
    }
    if (stem !== record.citekey) {
      pushError('NOTE_PATH_CITEKEY_MISMATCH', row.line, sid, `note_path basename "${stem}" does not match citekey "${record.citekey}"`);
      continue;
    }

    if (!repoRoot) continue;

    const pack = CONTENT_PACKS.find((entry) => notePath.startsWith(`${entry.mountDir}/`)) ?? null;
    if (!pack) {
      if (!isRegularFile(join(repoRoot, notePath))) {
        pushError('MISSING_IN_REPO_NOTE', row.line, sid, `Missing in-repo note file "${notePath}"`);
      }
      continue;
    }

    const mountPoint = join(repoRoot, pack.mountDir);
    let mountLstat = null;
    try {
      mountLstat = lstatSync(mountPoint);
    } catch {
      mountLstat = null;
    }

    if (mountLstat !== null) {
      if (!existsSync(mountPoint)) {
        pushError('BROKEN_PACK_SYMLINK', row.line, sid, `Broken symlink at content pack mount "${pack.mountDir}" for "${notePath}"`);
      } else if (!isRegularFile(join(repoRoot, notePath))) {
        pushError('MISSING_PACK_NOTE', row.line, sid, `Content pack "${pack.id}" is mounted at "${pack.mountDir}", but "${notePath}" is missing`);
      }
      continue;
    }

    const configuredPackDir = packDirs[pack.id] || env?.[pack.envVar] || '';
    if (configuredPackDir !== '') {
      if (!existsSync(configuredPackDir) || !isRegularFile(join(configuredPackDir, notePath))) {
        pushError('MISSING_PACK_NOTE', row.line, sid, `Configured "${pack.id}" directory "${configuredPackDir}" is missing "${notePath}"`);
      }
      continue;
    }

    if (requirePacks) {
      pushError('MISSING_CONTENT_PACK', row.line, sid, `Required content pack "${pack.id}" is not installed for "${notePath}"`);
    } else {
      pushWarning(
        'MISSING_CONTENT_PACK',
        row.line,
        sid,
        `Content pack "${pack.id}" is not installed; format validated for "${notePath}" (skipped file presence check)`,
        { packId: pack.id, notePath },
      );
    }
  }

  if (checkParameterSources && repoRoot) {
    const paramFiles = [
      ...collectParameterFiles(join(repoRoot, 'organs')),
      ...collectParameterFiles(join(repoRoot, 'lib')),
    ];
    for (const file of paramFiles) {
      let data;
      try {
        data = JSON.parse(readFileSync(file, 'utf8'));
      } catch (error) {
        pushError('INVALID_PARAMETER_JSON', 1, null, `${file}: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      if (!Array.isArray(data?.parameters)) continue;
      for (const param of data.parameters) {
        if (typeof param?.source === 'string' && param.source !== '' && !registeredSourceIds.has(param.source)) {
          pushError(
            'UNREGISTERED_PARAMETER_SOURCE',
            1,
            param.source,
            `Parameter "${param.id}" references unregistered source "${param.source}"`,
          );
        }
      }
    }
  }

  return {
    ok: errors.length === 0,
    rowCount: dataRows.length,
    errors,
    warnings,
  };
}

export function validateSourceIndexFile({
  csvPath,
  repoRoot = null,
  packDirs = {},
  requirePacks = false,
  checkParameterSources = true,
  env = process.env,
} = {}) {
  const resolvedCsv = resolve(csvPath);
  const resolvedRoot = repoRoot ? resolve(repoRoot) : resolve(dirname(resolvedCsv), '../../..');
  const csvText = readFileSync(resolvedCsv, 'utf8');
  return validateSourceIndex({
    csvText,
    repoRoot: resolvedRoot,
    packDirs,
    requirePacks,
    checkParameterSources,
    env,
  });
}

function parseCliArgs(argv) {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  const opts = {
    csvPath: join(repoRoot, 'organs/human-organs/references/source-index.csv'),
    repoRoot,
    packDirs: {},
    requirePacks: false,
    checkParameterSources: true,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--csv' && argv[i + 1]) {
      opts.csvPath = resolve(argv[++i]);
    } else if (arg === '--repo-root' && argv[i + 1]) {
      opts.repoRoot = resolve(argv[++i]);
    } else if (arg === '--nsfw-dir' && argv[i + 1]) {
      opts.packDirs['dsh-body-nsfw'] = resolve(argv[++i]);
    } else if (arg === '--require-packs') {
      opts.requirePacks = true;
    } else if (arg === '--no-parameter-sources') {
      opts.checkParameterSources = false;
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCliArgs(process.argv.slice(2));
    const report = validateSourceIndexFile(opts);
    for (const warning of report.warnings) {
      console.warn(`[WARN ${warning.code}] line ${warning.line} (${warning.sourceId ?? '-'}): ${warning.message}`);
    }
    for (const err of report.errors) {
      console.error(`[ERR ${err.code}] line ${err.line} (${err.sourceId ?? '-'}): ${err.message}`);
    }
    console.log(
      `source-index: ${report.rowCount} rows checked, ${report.errors.length} error(s), ${report.warnings.length} warning(s).`,
    );
    process.exitCode = report.ok ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
