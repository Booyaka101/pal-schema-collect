// UE4SS 4.0.0 Header Dump / .usmap / JSON snapshot ingestion and structured
// diffing for palschema-hub atomic PR payloads.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as zlib from 'node:zlib';

const USMAP_MAGIC = 0x30c4;

const USMAP_PROPERTY_TYPES = [
  'ByteProperty', 'BoolProperty', 'IntProperty', 'FloatProperty', 'ObjectProperty', 'NameProperty',
  'DelegateProperty', 'DoubleProperty', 'ArrayProperty', 'StructProperty', 'StrProperty', 'TextProperty',
  'InterfaceProperty', 'MulticastDelegateProperty', 'WeakObjectProperty', 'LazyObjectProperty',
  'AssetObjectProperty', 'SoftObjectProperty', 'UInt64Property', 'UInt32Property', 'UInt16Property',
  'Int64Property', 'Int16Property', 'Int8Property', 'MapProperty', 'SetProperty', 'EnumProperty',
  'FieldPathProperty', 'OptionalProperty', 'Utf8StrProperty', 'AnsiStrProperty',
];

const USMAP_SCALAR_CPP = {
  ByteProperty: 'uint8',
  BoolProperty: 'bool',
  IntProperty: 'int32',
  FloatProperty: 'float',
  DoubleProperty: 'double',
  NameProperty: 'FName',
  StrProperty: 'FString',
  Utf8StrProperty: 'FString',
  AnsiStrProperty: 'FString',
  TextProperty: 'FText',
  UInt64Property: 'uint64',
  UInt32Property: 'uint32',
  UInt16Property: 'uint16',
  Int64Property: 'int64',
  Int16Property: 'int16',
  Int8Property: 'int8',
  ObjectProperty: 'UObject*',
  WeakObjectProperty: 'TWeakObjectPtr<UObject>',
  LazyObjectProperty: 'TLazyObjectPtr<UObject>',
  SoftObjectProperty: 'TSoftObjectPtr<UObject>',
  AssetObjectProperty: 'TSoftObjectPtr<UObject>',
  InterfaceProperty: 'TScriptInterface<IInterface>',
  DelegateProperty: 'FScriptDelegate',
  MulticastDelegateProperty: 'FMulticastScriptDelegate',
  FieldPathProperty: 'TFieldPath<FProperty>',
};

const BASE_SKIP = new Set(['FTableRowBase', 'TableRowBase', 'UObject', 'Object', 'AActor', 'Actor']);

/** Parse a Steam appmanifest_*.acf file for buildid and install metadata. */
export function parseSteamManifest(acfPath) {
  const text = readFileSync(acfPath, 'utf8');
  const readKey = (k) => text.match(new RegExp(`"${k}"\\s+"([^"]*)"`))?.[1] ?? null;
  const buildid = readKey('buildid');
  if (!buildid) return null;
  return {
    appid: readKey('appid'),
    name: readKey('name'),
    buildid,
    stateFlags: readKey('StateFlags'),
  };
}

/** Resolve Steam buildid from explicit flag, manifest file, nearby acf, or snapshot JSON. */
export function discoverBuildId(snapshotPath, explicitBuildId, manifestPath, snapshotJson) {
  if (explicitBuildId) return String(explicitBuildId).trim();
  if (manifestPath) {
    if (!existsSync(manifestPath)) throw new Error(`Steam manifest not found: ${manifestPath}`);
    const parsed = parseSteamManifest(manifestPath);
    if (!parsed?.buildid) throw new Error(`Steam manifest has no buildid: ${manifestPath}`);
    return parsed.buildid;
  }
  if (snapshotJson?.buildid) return String(snapshotJson.buildid).trim();
  const baseDir = existsSync(snapshotPath) && statSync(snapshotPath).isDirectory()
    ? snapshotPath
    : path.dirname(snapshotPath);
  for (const dir of [baseDir, path.dirname(baseDir), path.dirname(path.dirname(baseDir))]) {
    const candidate = path.join(dir, 'appmanifest_1623730.acf');
    if (existsSync(candidate)) {
      const parsed = parseSteamManifest(candidate);
      if (parsed?.buildid) return parsed.buildid;
    }
  }
  return null;
}

function formatUsmapType(node) {
  if (!node || !node.type) return 'unknown';
  if (node.type === 'EnumProperty') return node.enum || formatUsmapType(node.inner);
  if (node.type === 'StructProperty') {
    if (!node.struct) return 'FStruct';
    return node.struct.startsWith('F') ? node.struct : `F${node.struct}`;
  }
  if (node.type === 'ArrayProperty') return `TArray<${formatUsmapType(node.inner)}>`;
  if (node.type === 'SetProperty') return `TSet<${formatUsmapType(node.inner)}>`;
  if (node.type === 'OptionalProperty') return `TOptional<${formatUsmapType(node.inner)}>`;
  if (node.type === 'MapProperty') return `TMap<${formatUsmapType(node.inner)}, ${formatUsmapType(node.value)}>`;
  return USMAP_SCALAR_CPP[node.type] || node.type;
}

function ensureBytes(buf, offset, count, label) {
  if (count < 0 || offset < 0 || offset + count > buf.length) {
    throw new Error(
      `invalid .usmap file: truncated ${label} (need ${count} bytes at offset ${offset}, have ${Math.max(0, buf.length - offset)})`
    );
  }
}

function decompressZlib(fn, compressed, decompressedSize, methodLabel) {
  try {
    const options = decompressedSize > 0 ? { maxOutputLength: decompressedSize } : undefined;
    return fn(compressed, options);
  } catch (e) {
    if (e?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(
        `invalid .usmap file: decompressed size mismatch for ${methodLabel} (header expects ${decompressedSize} bytes, payload expands further)`
      );
    }
    throw new Error(`invalid .usmap file: ${methodLabel} decompression failed: ${e.message}`);
  }
}

function decompressOodle(compressed, decompressedSize, oozBin) {
  if (!oozBin) {
    throw new Error(
      'compressed .usmap (method 1, Oodle) requires --ooz-bin <path> (or PALSC_OOZ_BIN)'
    );
  }
  const tempDir = mkdtempSync(path.join(tmpdir(), 'palsc-ooz-'));
  try {
    const inputPath = path.join(tempDir, 'input.bin');
    const outputPath = path.join(tempDir, 'output.bin');
    const jobPath = path.join(tempDir, 'job.txt');
    writeFileSync(inputPath, compressed);
    writeFileSync(jobPath, `FILE ${outputPath}\n0 ${compressed.length} ${decompressedSize}\n`, 'utf8');
    try {
      execFileSync(oozBin, [inputPath, jobPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const stderr = e.stderr ? Buffer.from(e.stderr).toString('utf8').trim() : '';
      throw new Error(`Oodle decompression via "${oozBin}" failed: ${stderr || e.message}`);
    }
    if (!existsSync(outputPath)) {
      throw new Error(`Oodle decompression via "${oozBin}" did not produce output file`);
    }
    return readFileSync(outputPath);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function decodeUsmapPayload(buf, offset, opts) {
  ensureBytes(buf, offset, 9, 'compression header');
  const compression = buf[offset++];
  const compressedSize = buf.readUInt32LE(offset);
  offset += 4;
  const decompressedSize = buf.readUInt32LE(offset);
  offset += 4;

  if (compression === 0) {
    let data;
    if (compressedSize > 0) {
      ensureBytes(buf, offset, compressedSize, 'uncompressed payload');
      data = buf.subarray(offset, offset + compressedSize);
    } else {
      data = buf.subarray(offset);
    }
    if (decompressedSize > 0 && data.length !== decompressedSize) {
      throw new Error(
        `invalid .usmap file: decompressed size mismatch (expected ${decompressedSize} bytes, got ${data.length})`
      );
    }
    return { compression, data };
  }

  if (compression !== 1 && compression !== 2 && compression !== 3) {
    throw new Error(`unsupported .usmap compression method ${compression}`);
  }
  if (compressedSize === 0) {
    throw new Error(`invalid .usmap file: compressed payload has zero size (method ${compression})`);
  }
  ensureBytes(buf, offset, compressedSize, 'compressed payload');
  const compressed = buf.subarray(offset, offset + compressedSize);

  let data;
  if (compression === 1) {
    data = decompressOodle(compressed, decompressedSize, opts.oozBin || process.env.PALSC_OOZ_BIN || null);
  } else if (compression === 2) {
    data = decompressZlib(zlib.brotliDecompressSync, compressed, decompressedSize, 'Brotli');
  } else {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error(
        'compressed .usmap (method 3, Zstd) requires Node.js >= 22.15 (or >= 23.8 / >= 24) with built-in zlib.zstdDecompressSync'
      );
    }
    data = decompressZlib(zlib.zstdDecompressSync, compressed, decompressedSize, 'Zstd');
  }

  if (data.length !== decompressedSize) {
    throw new Error(
      `invalid .usmap file: decompressed size mismatch (expected ${decompressedSize} bytes, got ${data.length})`
    );
  }
  return { compression, data };
}

/**
 * Parse an Unreal .usmap (v1-v4) buffer into structs and enums.
 * Supports versioned headers and None (0), Oodle (1, via opts.oozBin or
 * PALSC_OOZ_BIN), Brotli (2), and Zstd (3, Node 22.15+/23.8+/24+) payloads.
 */
export function parseUsmapBuffer(buf, opts = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) throw new Error('invalid .usmap file: buffer too short');
  if (buf.readUInt16LE(0) !== USMAP_MAGIC) throw new Error('not a .usmap file (bad magic)');
  const version = buf[2];
  let o = 3;
  const hasVersioning = buf.readInt32LE(o);
  o += 4;
  let versioning = null;
  if (hasVersioning !== 0) {
    ensureBytes(buf, o, 12, 'versioning header');
    const fileVersionUE4 = buf.readInt32LE(o);
    o += 4;
    const fileVersionUE5 = buf.readInt32LE(o);
    o += 4;
    const customVersionCount = buf.readUInt32LE(o);
    o += 4;
    ensureBytes(buf, o, customVersionCount * 20, 'custom versions');
    const customVersions = [];
    for (let i = 0; i < customVersionCount; i++) {
      const guid = buf.subarray(o, o + 16).toString('hex');
      const customVersion = buf.readInt32LE(o + 16);
      o += 20;
      customVersions.push({ guid, version: customVersion });
    }
    ensureBytes(buf, o, 4, 'NetCL');
    const netCL = buf.readUInt32LE(o);
    o += 4;
    versioning = { fileVersionUE4, fileVersionUE5, customVersions, netCL };
  }

  const { compression, data } = decodeUsmapPayload(buf, o, opts);
  o = 0;

  const longName = version >= 2;
  const largeEnums = version >= 3;
  const rdU8 = () => {
    ensureBytes(data, o, 1, 'uint8');
    return data[o++];
  };
  const rdU16 = () => {
    ensureBytes(data, o, 2, 'uint16');
    const v = data.readUInt16LE(o);
    o += 2;
    return v;
  };
  const rdI32 = () => {
    ensureBytes(data, o, 4, 'int32');
    const v = data.readInt32LE(o);
    o += 4;
    return v;
  };
  const rdU32 = () => {
    ensureBytes(data, o, 4, 'uint32');
    const v = data.readUInt32LE(o);
    o += 4;
    return v;
  };
  const rdI64 = () => {
    ensureBytes(data, o, 8, 'int64');
    const v = Number(data.readBigInt64LE(o));
    o += 8;
    return v;
  };
  const rdLen = () => (longName ? rdU16() : rdU8());
  const rdStr = (n) => {
    ensureBytes(data, o, n, 'string');
    const s = data.toString('utf8', o, o + n);
    o += n;
    return s;
  };

  const names = [];
  const nameCount = rdU32();
  for (let i = 0; i < nameCount; i++) names.push(rdStr(rdLen()));
  const rdName = () => {
    const idx = rdI32();
    return idx === -1 ? null : names[idx];
  };

  const enums = {};
  const enumCount = rdU32();
  for (let i = 0; i < enumCount; i++) {
    const enumName = rdName();
    const valCount = largeEnums ? rdU16() : rdU8();
    const entries = {};
    for (let v = 0; v < valCount; v++) {
      const value = rdI64();
      const memberName = rdName();
      if (memberName && !/_MAX$/i.test(memberName)) entries[memberName] = value;
    }
    if (enumName) enums[enumName] = entries;
  }

  const rdType = () => {
    const type = USMAP_PROPERTY_TYPES[rdU8()] || 'UnknownProperty';
    const node = { type };
    if (type === 'EnumProperty') {
      node.inner = rdType();
      node.enum = rdName();
    } else if (type === 'StructProperty') {
      node.struct = rdName();
    } else if (type === 'SetProperty' || type === 'ArrayProperty' || type === 'OptionalProperty') {
      node.inner = rdType();
    } else if (type === 'MapProperty') {
      node.inner = rdType();
      node.value = rdType();
    }
    return node;
  };

  const rawStructs = new Map();
  const structCount = rdU32();
  for (let i = 0; i < structCount; i++) {
    const name = rdName();
    const superName = rdName();
    const propCount = rdU16();
    const serializable = rdU16();
    const props = [];
    for (let p = 0; p < serializable; p++) {
      const index = rdU16();
      const arraySize = rdU8();
      const propName = rdName();
      const typeNode = rdType();
      props.push({ index, arraySize, name: propName, type: formatUsmapType(typeNode) });
    }
    props.sort((a, b) => a.index - b.index);
    if (name) rawStructs.set(name, { super: superName, propCount, props });
  }

  const structs = {};
  for (const name of [...rawStructs.keys()].sort()) {
    const chain = [];
    const seen = new Set();
    for (let cur = name; cur && !seen.has(cur); ) {
      seen.add(cur);
      const s = rawStructs.get(cur);
      if (!s) break;
      chain.push(s);
      cur = s.super;
    }
    chain.reverse();
    const fields = {};
    for (const s of chain) {
      for (const p of s.props) {
        if (!p.name) continue;
        fields[p.name] = p.arraySize > 1 ? `${p.type}[${p.arraySize}]` : p.type;
      }
    }
    if (Object.keys(fields).length > 0) structs[name] = fields;
  }

  return {
    usmapVersion: version,
    compression,
    ...(versioning ? { versioning } : {}),
    structs,
    enums,
  };
}

function collectFilesRecursive(target, predicate) {
  const st = statSync(target);
  if (st.isFile()) return predicate(target) ? [target] : [];
  const out = [];
  for (const entry of readdirSync(target).sort()) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const full = path.join(target, entry);
    const s = statSync(full);
    if (s.isDirectory()) out.push(...collectFilesRecursive(full, predicate));
    else if (predicate(full)) out.push(full);
  }
  return out;
}

function stripCppComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

function extractBalancedBlock(text, openBraceIdx) {
  let depth = 0;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return { body: text.slice(openBraceIdx + 1, i), endIdx: i };
    }
  }
  return null;
}

function normalizeCppType(raw) {
  return raw
    .replace(/\b(?:class|struct|enum)\s+/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([<>,*&])/g, '$1')
    .replace(/([<,])\s+/g, '$1')
    .replace(/,(?!\s)/g, ', ')
    .trim();
}

function parseStructMembers(body) {
  const fields = [];
  const cleaned = body.replace(/UPROPERTY\((?:[^()]|\([^()]*\))*\)/g, '');
  let nestedDepth = 0;
  for (const rawLine of cleaned.split('\n')) {
    const line = rawLine.trim();
    if (!line) continue;
    const opens = (line.match(/\{/g) || []).length;
    const closes = (line.match(/\}/g) || []).length;
    if (nestedDepth > 0) {
      nestedDepth += opens - closes;
      continue;
    }
    if (opens > 0) {
      nestedDepth += opens - closes;
      continue;
    }
    if (
      !line.endsWith(';') ||
      line.includes('(') ||
      /^(?:public|private|protected|friend|typedef|using|static|virtual|GENERATED_BODY|GENERATED_USTRUCT_BODY)\b/.test(line)
    ) {
      continue;
    }
    const stmt = line.slice(0, -1).replace(/\s*=\s*[^;]+$/, '').trim();
    const m = /^([A-Za-z_][A-Za-z0-9_<>,:\s*&]+?)\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*\[\s*(\d+)\s*\])?(?:\s*:\s*\d+)?$/.exec(stmt);
    if (!m) continue;
    const name = m[2];
    if (/^padding_0x/i.test(name)) continue;
    const baseType = normalizeCppType(m[1]);
    fields.push({ name, type: m[3] ? `${baseType}[${m[3]}]` : baseType });
  }
  return fields;
}

function parseHeaderText(text, rawStructs, enums) {
  const cleaned = stripCppComments(text);

  // Enums: `enum class EName : uint8 { ... };` or `enum EName { ... };`
  const enumRe = /\benum(?:\s+class)?\s+([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*[A-Za-z0-9_\s]+)?\s*\{/g;
  let em;
  while ((em = enumRe.exec(cleaned))) {
    const block = extractBalancedBlock(cleaned, em.index + em[0].length - 1);
    if (!block) continue;
    const enumName = em[1];
    const entries = {};
    let nextVal = 0;
    for (const part of block.body.split(',')) {
      const item = part.trim();
      if (!item) continue;
      const kv = /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*=\s*(-?(?:0x[0-9a-fA-F]+|\d+)))?$/.exec(item);
      if (!kv) continue;
      const member = kv[1];
      const val = kv[2] !== undefined ? Number(kv[2]) : nextVal;
      nextVal = val + 1;
      if (/_MAX$/i.test(member)) continue;
      entries[member] = val;
    }
    if (Object.keys(entries).length > 0) enums[enumName] = entries;
    enumRe.lastIndex = block.endIdx + 1;
  }

  // Structs and classes (UE4SS 4.0.0 CXXHeaderDump + Unreal SDK headers)
  const structRe = /\b(?:struct|class)\s+(?:[A-Z0-9_]+_API\s+)?([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*public\s+([A-Za-z_][A-Za-z0-9_]*))?\s*\{/g;
  let sm;
  while ((sm = structRe.exec(cleaned))) {
    const block = extractBalancedBlock(cleaned, sm.index + sm[0].length - 1);
    if (!block) continue;
    const rawName = sm[1];
    const parent = sm[2] || null;
    const members = parseStructMembers(block.body);
    const key = rawName.startsWith('F') && rawName.length > 1 && /[A-Z]/.test(rawName[1])
      ? rawName.slice(1)
      : rawName;
    if (members.length > 0 || (parent && /TableRowBase/.test(parent))) {
      rawStructs.set(key, { rawName, parent, members });
    }
    structRe.lastIndex = block.endIdx + 1;
  }
}

function resolveInheritedStructs(rawStructs) {
  const structs = {};
  const stripF = (n) => (n && n.startsWith('F') && n.length > 1 && /[A-Z]/.test(n[1]) ? n.slice(1) : n);
  for (const name of [...rawStructs.keys()].sort()) {
    const chain = [];
    const seen = new Set();
    for (let cur = name; cur && !seen.has(cur); ) {
      seen.add(cur);
      const entry = rawStructs.get(cur);
      if (!entry) break;
      chain.push(entry);
      if (!entry.parent || BASE_SKIP.has(entry.parent)) break;
      cur = stripF(entry.parent);
    }
    chain.reverse();
    const fields = {};
    for (const entry of chain) {
      for (const f of entry.members) fields[f.name] = f.type;
    }
    if (Object.keys(fields).length > 0) structs[name] = fields;
  }
  return structs;
}

function extractTableMappingsFromDir(dir) {
  const tableToStruct = {};
  const dataTableFields = {};
  const manifestPath = path.join(dir, '_manifest.json');
  if (existsSync(manifestPath)) {
    try {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
      for (const item of m.generatedTables || []) {
        if (item.table && item.rowStruct) {
          tableToStruct[item.table] = item.rowStruct.replace(/^F/, '');
        }
      }
    } catch {
      /* ignore malformed manifest */
    }
  }
  const schemaFiles = collectFilesRecursive(dir, (p) => /^DT_.+\.schema\.json$/.test(path.basename(p)));
  for (const file of schemaFiles) {
    try {
      const schema = JSON.parse(readFileSync(file, 'utf8'));
      const table = path.basename(file, '.schema.json');
      const rowStruct = /rowStruct=([A-Za-z0-9_]+)/.exec(String(schema.$comment || ''))?.[1];
      if (rowStruct) tableToStruct[table] = rowStruct.replace(/^F/, '');
      const props = schema.properties || schema.additionalProperties?.properties;
      if (props && typeof props === 'object') {
        const fields = {};
        for (const [k, v] of Object.entries(props)) {
          if (k === '$Filters') continue;
          fields[k] = typeof v?.type === 'string'
            ? v.type
            : Array.isArray(v?.type)
              ? v.type.join('|')
              : v?.oneOf
                ? 'array'
                : 'any';
        }
        dataTableFields[table] = fields;
      }
    } catch {
      /* ignore unreadable schema file */
    }
  }
  return { tableToStruct, dataTableFields };
}

/** Parse a table-map JSON file (plain map, palschema-hub structs JSON, or _manifest.json). */
export function loadTableMap(mapPath) {
  if (!existsSync(mapPath)) throw new Error(`table map not found: ${mapPath}`);
  const raw = JSON.parse(readFileSync(mapPath, 'utf8'));
  const out = {};
  if (raw && typeof raw.tableToStruct === 'object') {
    for (const [t, s] of Object.entries(raw.tableToStruct)) out[t] = String(s).replace(/^F/, '');
    return out;
  }
  if (Array.isArray(raw?.generatedTables)) {
    for (const item of raw.generatedTables) {
      if (item.table && item.rowStruct) out[item.table] = String(item.rowStruct).replace(/^F/, '');
    }
    return out;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [t, s] of Object.entries(raw)) {
      if (t.startsWith('DT_') && typeof s === 'string') out[t] = s.replace(/^F/, '');
    }
    return out;
  }
  throw new Error(`unrecognized table map format in ${mapPath}`);
}

/**
 * Load a snapshot from a UE4SS 4.0.0 C++ Header Dump dir/file, a .usmap binary,
 * a palschema-hub structs JSON, or a directory of DT_*.schema.json files.
 */
export function loadSnapshot(targetPath, opts = {}) {
  if (!targetPath || !existsSync(targetPath)) {
    throw new Error(`snapshot path does not exist: ${targetPath}`);
  }
  const st = statSync(targetPath);
  const ue4ssVersion = opts.ue4ssVersion || '4.0.0';
  let sourceKind = '';
  let structs = {};
  let enums = {};
  let tableToStruct = {};
  let dataTableFields = {};
  let jsonMeta = null;
  let usmapVersion = null;

  if (st.isFile() && targetPath.toLowerCase().endsWith('.usmap')) {
    sourceKind = 'usmap';
    const parsed = parseUsmapBuffer(readFileSync(targetPath), { oozBin: opts.oozBin });
    structs = parsed.structs;
    enums = parsed.enums;
    usmapVersion = parsed.usmapVersion;
  } else if (st.isFile() && targetPath.toLowerCase().endsWith('.json')) {
    sourceKind = 'json-snapshot';
    jsonMeta = JSON.parse(readFileSync(targetPath, 'utf8'));
    if (!jsonMeta || typeof jsonMeta !== 'object' || !jsonMeta.structs) {
      throw new Error(`JSON snapshot missing "structs" object: ${targetPath}`);
    }
    structs = jsonMeta.structs;
    enums = jsonMeta.enums || {};
    tableToStruct = { ...(jsonMeta.tableToStruct || {}) };
    dataTableFields = jsonMeta.dataTables || {};
  } else {
    const headerFiles = collectFilesRecursive(targetPath, (p) => /\.hpp?$/i.test(p));
    const tableInfo = st.isDirectory() ? extractTableMappingsFromDir(targetPath) : { tableToStruct: {}, dataTableFields: {} };
    tableToStruct = tableInfo.tableToStruct;
    dataTableFields = tableInfo.dataTableFields;

    if (headerFiles.length > 0) {
      sourceKind = 'ue4ss-header-dump';
      const rawStructs = new Map();
      for (const hf of headerFiles) parseHeaderText(readFileSync(hf, 'utf8'), rawStructs, enums);
      structs = resolveInheritedStructs(rawStructs);
    } else if (Object.keys(dataTableFields).length > 0) {
      sourceKind = 'schema-dir';
    } else {
      throw new Error(`no UE4SS .h headers, .usmap, JSON snapshot, or DT_*.schema.json found in ${targetPath}`);
    }
  }

  if (opts.tableMap) {
    Object.assign(tableToStruct, loadTableMap(opts.tableMap));
  }

  const buildid = discoverBuildId(targetPath, opts.buildid, opts.manifest, jsonMeta);
  const version =
    opts.version ||
    jsonMeta?.palworldVersion ||
    (buildid ? `build-${buildid}` : path.basename(targetPath, path.extname(targetPath)));

  return {
    palworldVersion: version,
    buildid,
    ue4ssVersion: jsonMeta?.ue4ssVersion || ue4ssVersion,
    sourceKind,
    ...(usmapVersion !== null ? { usmapVersion } : {}),
    ...(jsonMeta?.sdkCommit ? { sdkCommit: jsonMeta.sdkCommit } : {}),
    ...(jsonMeta?.sdkDate ? { sdkDate: jsonMeta.sdkDate } : {}),
    structs,
    enums,
    tableToStruct,
    dataTableFields,
  };
}

const normName = (n) => n.toLowerCase().replace(/[_ ]/g, '');

function oneDeletionApart(a, b) {
  if (a === b) return false;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  let p = 0;
  while (p < short.length && short[p] === long[p]) p++;
  let s = 0;
  while (s < short.length - p && short[short.length - 1 - s] === long[long.length - 1 - s]) s++;
  return p + s >= short.length;
}

/** Diff two {field: type} maps using palschema-hub's conservative rename heuristic. */
export function diffFieldMap(fromFields, toFields) {
  const removed = [];
  const added = [];
  const retyped = [];
  for (const [field, type] of Object.entries(fromFields)) {
    if (!(field in toFields)) removed.push({ field, type });
    else if (toFields[field] !== type) retyped.push({ field, from: type, to: toFields[field] });
  }
  for (const [field, type] of Object.entries(toFields)) {
    if (!(field in fromFields)) added.push({ field, type });
  }

  const renames = [];
  for (const r of removed) {
    const high = added.filter((a) => a.type === r.type && normName(a.field) === normName(r.field));
    const medium = high.length
      ? []
      : added.filter((a) => a.type === r.type && oneDeletionApart(a.field, r.field));
    const candidates = high.length ? high : medium;
    if (!candidates.length) continue;
    renames.push({
      from: r.field,
      to: candidates[0].field,
      type: r.type,
      confidence: high.length ? 'high' : 'medium',
      ...(candidates.length > 1 ? { altCandidates: candidates.slice(1).map((c) => c.field) } : {}),
    });
  }
  return { added, removed, retyped, renames };
}

function diffEnumMap(fromVals, toVals) {
  const added = [];
  const removed = [];
  const changed = [];
  for (const [name, value] of Object.entries(fromVals)) {
    if (!(name in toVals)) removed.push({ name, value });
    else if (toVals[name] !== value) changed.push({ name, from: value, to: toVals[name] });
  }
  for (const [name, value] of Object.entries(toVals)) {
    if (!(name in fromVals)) added.push({ name, value });
  }
  return { added, removed, changed };
}

/**
 * Compute structured struct, property, enum, and DataTable deltas between two
 * snapshots, compatible with palschema-hub's diffs/<from>..<to>.json schema.
 */
export function diffSnapshots(fromSnap, toSnap) {
  const tableToStruct = { ...fromSnap.tableToStruct, ...toSnap.tableToStruct };
  const tablesFor = (structName) =>
    Object.keys(tableToStruct).filter((t) => tableToStruct[t] === structName).sort();

  const structsAdded = Object.keys(toSnap.structs).filter((s) => !(s in fromSnap.structs)).sort();
  const structsRemoved = Object.keys(fromSnap.structs).filter((s) => !(s in toSnap.structs)).sort();
  const structs = {};
  const affectedTables = {};

  for (const name of Object.keys(fromSnap.structs).sort()) {
    if (!(name in toSnap.structs)) continue;
    const d = diffFieldMap(fromSnap.structs[name], toSnap.structs[name]);
    if (!d.added.length && !d.removed.length && !d.retyped.length) continue;
    const tables = tablesFor(name);
    structs[name] = { ...d, tables };
    for (const t of tables) affectedTables[t] = name;
  }

  const enumsAdded = Object.keys(toSnap.enums).filter((e) => !(e in fromSnap.enums)).sort();
  const enumsRemoved = Object.keys(fromSnap.enums).filter((e) => !(e in toSnap.enums)).sort();
  const enums = {};
  for (const name of Object.keys(fromSnap.enums).sort()) {
    if (!(name in toSnap.enums)) continue;
    const d = diffEnumMap(fromSnap.enums[name], toSnap.enums[name]);
    if (!d.added.length && !d.removed.length && !d.changed.length) continue;
    enums[name] = d;
  }

  // DataTable deltas: combine row-struct rollups with direct DT_*.schema.json diffs.
  const allFromTables = new Set([
    ...Object.keys(fromSnap.tableToStruct),
    ...Object.keys(fromSnap.dataTableFields || {}),
  ]);
  const allToTables = new Set([
    ...Object.keys(toSnap.tableToStruct),
    ...Object.keys(toSnap.dataTableFields || {}),
  ]);
  const tablesAdded = [...allToTables].filter((t) => !allFromTables.has(t)).sort();
  const tablesRemoved = [...allFromTables].filter((t) => !allToTables.has(t)).sort();

  const dataTables = {};
  for (const [table, rowStruct] of Object.entries(affectedTables)) {
    dataTables[table] = { rowStruct, ...structs[rowStruct] };
    delete dataTables[table].tables;
  }
  for (const table of Object.keys(fromSnap.dataTableFields || {}).sort()) {
    if (!(table in (toSnap.dataTableFields || {}))) continue;
    if (table in dataTables) continue;
    const d = diffFieldMap(fromSnap.dataTableFields[table], toSnap.dataTableFields[table]);
    if (!d.added.length && !d.removed.length && !d.retyped.length) continue;
    const rowStruct = tableToStruct[table] || '';
    affectedTables[table] = rowStruct;
    dataTables[table] = { rowStruct, ...d };
  }

  const allKnownTables = [...new Set([...allFromTables, ...allToTables])].sort();
  const unchangedTables = allKnownTables.filter(
    (t) => !(t in affectedTables) && !tablesAdded.includes(t) && !tablesRemoved.includes(t)
  );

  const changedStructs = Object.keys(structs).length;
  const changedEnums = Object.keys(enums).length;
  const nAdded = Object.values(structs).reduce((n, s) => n + s.added.length, 0);
  const nRemoved = Object.values(structs).reduce((n, s) => n + s.removed.length, 0);
  const nRetyped = Object.values(structs).reduce((n, s) => n + s.retyped.length, 0);
  const hasChanges =
    changedStructs > 0 ||
    structsAdded.length > 0 ||
    structsRemoved.length > 0 ||
    changedEnums > 0 ||
    enumsAdded.length > 0 ||
    enumsRemoved.length > 0 ||
    Object.keys(affectedTables).length > 0 ||
    tablesAdded.length > 0 ||
    tablesRemoved.length > 0;

  const summary = hasChanges
    ? `${changedStructs} row struct(s) changed (${nAdded} field(s) added, ${nRemoved} removed, ${nRetyped} retyped); ` +
      `${structsAdded.length} struct(s) new, ${structsRemoved.length} gone; ` +
      `${changedEnums} enum(s) changed (${enumsAdded.length} new, ${enumsRemoved.length} gone); ` +
      `${Object.keys(affectedTables).length} DT_* table(s) affected`
    : 'no row-struct, enum, or DataTable changes';

  const snapMeta = (s) => ({
    requested: s.palworldVersion,
    palworldVersion: s.palworldVersion,
    buildid: s.buildid,
    sourceKind: s.sourceKind,
    ue4ssVersion: s.ue4ssVersion,
    ...(s.sdkCommit ? { sdkCommit: s.sdkCommit } : {}),
    ...(s.sdkDate ? { sdkDate: s.sdkDate } : {}),
  });

  return {
    from: snapMeta(fromSnap),
    to: snapMeta(toSnap),
    summary,
    hasChanges,
    structs,
    structsAdded,
    structsRemoved,
    enums,
    enumsAdded,
    enumsRemoved,
    dataTables,
    tablesAdded,
    tablesRemoved,
    affectedTables,
    unchangedTables,
    tableToStruct,
  };
}

/** Render a palschema-hub compatible Markdown diff report (no em dashes). */
export function renderDiffMarkdown(diff) {
  const lines = [
    `# Palworld ${diff.from.palworldVersion} -> ${diff.to.palworldVersion} schema snapshot diff`,
    '',
    `From: \`${diff.from.palworldVersion}\` (source: \`${diff.from.sourceKind}\`, Steam buildid: \`${diff.from.buildid ?? 'unpinned'}\`, UE4SS: \`${diff.from.ue4ssVersion}\`)`,
    `To: \`${diff.to.palworldVersion}\` (source: \`${diff.to.sourceKind}\`, Steam buildid: \`${diff.to.buildid ?? 'unpinned'}\`, UE4SS: \`${diff.to.ue4ssVersion}\`)`,
    '',
    `**Summary:** ${diff.summary}`,
  ];

  for (const [name, s] of Object.entries(diff.structs)) {
    lines.push('', `## Struct: ${name}`);
    if (s.tables.length) lines.push(`Used by: ${s.tables.map((t) => `\`${t}\``).join(', ')}`);
    for (const r of s.removed) lines.push(`- removed \`${r.field}\` (${r.type})`);
    for (const a of s.added) lines.push(`- added \`${a.field}\` (${a.type})`);
    for (const r of s.retyped) lines.push(`- retyped \`${r.field}\`: \`${r.from}\` -> \`${r.to}\``);
    for (const r of s.renames) {
      const alts = r.altCandidates ? ` (alternate: ${r.altCandidates.map((c) => `\`${c}\``).join(', ')})` : '';
      lines.push(`- possible rename (${r.confidence} confidence): \`${r.from}\` -> \`${r.to}\`${alts}`);
    }
  }

  for (const [name, e] of Object.entries(diff.enums)) {
    lines.push('', `## Enum: ${name}`);
    for (const r of e.removed) lines.push(`- removed \`${r.name}\` (= ${r.value})`);
    for (const a of e.added) lines.push(`- added \`${a.name}\` (= ${a.value})`);
    for (const c of e.changed) lines.push(`- changed \`${c.name}\`: ${c.from} -> ${c.to}`);
  }

  if (diff.structsAdded.length) {
    lines.push('', `## Added structs (${diff.structsAdded.length})`, diff.structsAdded.map((s) => `\`${s}\``).join(', '));
  }
  if (diff.structsRemoved.length) {
    lines.push('', `## Removed structs (${diff.structsRemoved.length})`, diff.structsRemoved.map((s) => `\`${s}\``).join(', '));
  }
  if (diff.enumsAdded.length) {
    lines.push('', `## Added enums (${diff.enumsAdded.length})`, diff.enumsAdded.map((e) => `\`${e}\``).join(', '));
  }
  if (diff.enumsRemoved.length) {
    lines.push('', `## Removed enums (${diff.enumsRemoved.length})`, diff.enumsRemoved.map((e) => `\`${e}\``).join(', '));
  }
  if (diff.tablesAdded.length) {
    lines.push('', `## Added DataTables (${diff.tablesAdded.length})`, diff.tablesAdded.map((t) => `\`${t}\``).join(', '));
  }
  if (diff.tablesRemoved.length) {
    lines.push('', `## Removed DataTables (${diff.tablesRemoved.length})`, diff.tablesRemoved.map((t) => `\`${t}\``).join(', '));
  }
  if (diff.unchangedTables.length) {
    lines.push('', '## Unchanged DataTables', diff.unchangedTables.map((t) => `\`${t}\``).join(', '));
  }

  lines.push('');
  return lines.join('\n');
}

function sanitizeLabel(label) {
  return String(label).replace(/[^A-Za-z0-9._-]/g, '_');
}

/** Build an atomic palschema-hub compatible PR payload from two snapshots and their diff. */
export function buildHubPrPayload(fromSnap, toSnap, diff, opts = {}) {
  const fromLabel = sanitizeLabel(diff.from.palworldVersion);
  const toLabel = sanitizeLabel(diff.to.palworldVersion);
  const pair = `${fromLabel}..${toLabel}`;
  const generatedAt = opts.nowIso || new Date().toISOString();

  const structSnapshot = {
    palworldVersion: toSnap.palworldVersion,
    buildid: toSnap.buildid,
    ue4ssVersion: toSnap.ue4ssVersion,
    sourceKind: toSnap.sourceKind,
    generatedAt,
    structs: toSnap.structs,
    enums: toSnap.enums,
    tableToStruct: diff.tableToStruct,
  };

  const diffJsonPath = `diffs/${pair}.json`;
  const diffMdPath = `diffs/${pair}.md`;
  const structJsonPath = `structs/${toLabel}.json`;

  const files = [
    { path: structJsonPath, content: JSON.stringify(structSnapshot, null, 2) + '\n' },
    { path: diffJsonPath, content: JSON.stringify(diff, null, 2) + '\n' },
    { path: diffMdPath, content: renderDiffMarkdown(diff) },
  ];

  const buildTag = toSnap.buildid ? ` (Steam buildid ${toSnap.buildid})` : '';
  const commitMessage = `chore: add snapshot diff ${pair}${buildTag}`;
  const prTitle = `chore: snapshot diff ${pair}${buildTag}`;
  const prBody = [
    'Automated snapshot diff generated by `palsc snapshot-diff` (pal-schema-collect).',
    '',
    `- From: \`${diff.from.palworldVersion}\` (source: \`${diff.from.sourceKind}\`, Steam buildid: \`${diff.from.buildid ?? 'unpinned'}\`, UE4SS: \`${diff.from.ue4ssVersion}\`)`,
    `- To: \`${diff.to.palworldVersion}\` (source: \`${diff.to.sourceKind}\`, Steam buildid: \`${diff.to.buildid ?? 'unpinned'}\`, UE4SS: \`${diff.to.ue4ssVersion}\`)`,
    `- Summary: ${diff.summary}`,
    '',
    'Atomic payload files:',
    ...files.map((f) => `- \`${f.path}\``),
  ].join('\n');

  return {
    pair,
    fromLabel,
    toLabel,
    generatedAt,
    files,
    commitMessage,
    prTitle,
    prBody,
  };
}
