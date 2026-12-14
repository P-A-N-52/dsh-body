import { assertJsonValue, isPlainObject as isRecord } from '../json-safe.js';

const fieldSections = [
  ['fields', 'round-start'],
  ['published', 'last-published'],
];
const sections = new Set([...fieldSections.map(([name]) => name), 'config', 'functions', 'scan']);

function readFieldDeclaration(entry, id, section, index) {
  const where = `Body module "${id}" reads.${section}[${index}]`;
  if (!isRecord(entry)) throw new Error(`${where} must be an object`);
  for (const key of Object.keys(entry)) {
    if (!['source', 'unit', 'optionalPart', 'optionalField', 'fallback'].includes(key)) {
      throw new Error(`${where} has an unknown key "${key}"`);
    }
  }
  const { source, unit } = entry;
  if (typeof source !== 'string' || !source) {
    throw new Error(`${where} source must be a nonempty "partId.field" reference`);
  }
  const parts = source.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`${where} source "${source}" is not a "partId.field" reference`);
  }
  if (typeof unit !== 'string' || !unit) {
    throw new Error(`${where} unit must be a nonempty string`);
  }
  const optionalPart = Object.hasOwn(entry, 'optionalPart') ? entry.optionalPart : false;
  const optionalField = Object.hasOwn(entry, 'optionalField') ? entry.optionalField : false;
  if (typeof optionalPart !== 'boolean') throw new Error(`${where} optionalPart must be a boolean`);
  if (typeof optionalField !== 'boolean') throw new Error(`${where} optionalField must be a boolean`);
  const hasFallback = Object.hasOwn(entry, 'fallback');
  if ((optionalPart || optionalField) && !hasFallback) {
    throw new Error(`${where} optional reads must declare a fallback`);
  }
  if (!(optionalPart || optionalField) && hasFallback) {
    throw new Error(`${where} required reads must not declare a fallback`);
  }
  let fallback;
  if (hasFallback) {
    fallback = structuredClone(entry.fallback);
    assertJsonValue(fallback, `${where}.fallback`);
  }
  return {
    source,
    unit,
    optionalPart,
    optionalField,
    ...(hasFallback ? { fallback } : {}),
  };
}

function readNames(value, id, section) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || !name.trim())) {
    throw new Error(`Body module "${id}" reads.${section} must be an array of nonempty strings`);
  }
  if (new Set(value).size !== value.length) {
    throw new Error(`Body module "${id}" reads.${section} must not repeat names`);
  }
  return [...value];
}

// Validates the optional `reads` export and returns a JSON-safe declaration
// copy. The declaration separates round-start fields, last-published values,
// long-term configuration, io function dependencies and full-snapshot scans so
// those timings cannot be conflated in the schema.
export function normalizeReads(value, id) {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`Body module "${id}" reads must be an object`);
  for (const key of Object.keys(value)) {
    if (!sections.has(key)) throw new Error(`Body module "${id}" reads has an unknown key "${key}"`);
  }
  const normalized = {};
  for (const [section] of fieldSections) {
    if (value[section] === undefined) continue;
    if (!Array.isArray(value[section])) {
      throw new Error(`Body module "${id}" reads.${section} must be an array`);
    }
    normalized[section] = value[section].map((entry, index) => readFieldDeclaration(entry, id, section, index));
  }
  for (const section of ['config', 'functions']) {
    const names = readNames(value[section], id, section);
    if (names !== undefined) normalized[section] = names;
  }
  if (value.scan !== undefined) {
    if (typeof value.scan !== 'boolean') throw new Error(`Body module "${id}" reads.scan must be a boolean`);
    normalized.scan = value.scan;
  }
  return normalized;
}

// Validates reads against the same field registry used for writes. Missing
// required sources, missing required fields on mounted parts and unit
// conflicts reject assembly; declared optional sources are allowed to be
// absent. A source that is present but invalid is never treated as absent.
// `ioFunctions` is an optional per-module Set of function names exposed by the
// actual io context; when supplied, `reads.functions` is checked against it.
export function validateReads(descriptions, registry, { ioFunctions = null } = {}) {
  for (const { id, reads: rawReads } of descriptions) {
    const reads = normalizeReads(rawReads, id);
    if (reads === undefined) continue;
    for (const name of reads.functions ?? []) {
      if (ioFunctions === null) continue;
      const available = ioFunctions instanceof Map ? ioFunctions.get(id) : ioFunctions;
      if (!available || !available.has(name)) {
        throw new Error(`Body module "${id}" reads.functions "${name}" is not exposed by the io interface`);
      }
    }
    for (const [section] of fieldSections) {
      for (const read of reads[section] ?? []) {
        const [partId, field] = read.source.split('.');
        const where = `Body module "${id}" consumer source value "${read.source}"`;
        const part = registry.get(partId);
        if (part === undefined) {
          if (!read.optionalPart) throw new Error(`${where} is required but the source part is not loaded`);
          continue;
        }
        const declaration = part.get(field);
        if (declaration === undefined) {
          if (!read.optionalField) throw new Error(`${where} is required but the source field is not declared`);
          continue;
        }
        if (declaration.unit !== read.unit) {
          throw new Error(`${where} has unit "${declaration.unit}", expected "${read.unit}"`);
        }
      }
    }
  }
}

// Additive public-schema projection. `declared` entries have assembly-level
// validation (source part/field/unit); config and scan entries are shape-only;
// function entries name the validated io interface. `fieldsWithoutDeclaredConsumer`
// only lists fields no module *declared* reading; it does not prove a field is
// globally unread, because undeclared modules and owners may still read it.
export function projectReads(descriptions) {
  const declaredModules = [];
  const declared = [];
  const config = [];
  const functions = [];
  const scans = [];
  const claimed = new Set();
  for (const description of descriptions) {
    const reads = description.reads;
    if (reads === undefined) continue;
    declaredModules.push(description.id);
    for (const [section, timing] of fieldSections) {
      for (const read of reads[section] ?? []) {
        declared.push({
          consumer: description.id,
          source: read.source,
          unit: read.unit,
          timing,
          optionalPart: read.optionalPart,
          optionalField: read.optionalField,
          ...(Object.hasOwn(read, 'fallback') ? { fallback: structuredClone(read.fallback) } : {}),
          validation: 'assembly',
        });
        claimed.add(read.source);
      }
    }
    for (const name of reads.config ?? []) {
      config.push({ consumer: description.id, name, validation: 'shape-only' });
    }
    for (const name of reads.functions ?? []) {
      functions.push({ consumer: description.id, name, validation: 'io-interface' });
    }
    if (reads.scan === true) {
      scans.push({ consumer: description.id, kind: 'snapshot', validation: 'shape-only' });
    }
  }
  const fieldsWithoutDeclaredConsumer = [];
  for (const description of descriptions) {
    for (const field of Object.keys(description.fields ?? {})) {
      const source = `${description.id}.${field}`;
      if (!claimed.has(source)) fieldsWithoutDeclaredConsumer.push(source);
    }
  }
  return {
    coverage: {
      declaredModules,
      note: 'Only modules with a reads declaration are covered. A field without a declared consumer is not proven unread: its owner or a module without a declaration may still read it.',
    },
    declared,
    config,
    functions,
    scans,
    fieldsWithoutDeclaredConsumer,
  };
}
