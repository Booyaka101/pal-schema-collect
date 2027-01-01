// Offline test suite: unit tests for validation/conversion/hashing plus CLI
// exit-code tests. PALSC_API_BASE is pointed at an unroutable local port so any
// accidental network call fails loudly — which also lets us PROVE that invalid
// input exits before GitHub is ever touched.

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';
import { inspectSchema, normalizeContent, jsonDeepEqual } from '../src/validate.mjs';
import { convertRawToRegistry } from '../src/convert.mjs';
import { gitBlobSha } from '../src/github.mjs';
import { parseSchemaMeta, applySubmission, cmpVersions } from '../src/indexes.mjs';
import {
  parseSteamManifest,
  parseUsmapBuffer,
  loadSnapshot,
  diffSnapshots,
  buildHubPrPayload,
  renderDiffMarkdown,
} from '../src/snapshot.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fx = (...p) => path.join(root, 'test', 'fixtures', ...p);
const DEAD_API = 'http://127.0.0.1:9';

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ok ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function run(args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: { ...process.env, PALSC_API_BASE: DEAD_API, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => resolve({ code, stdout, stderr, all: stdout + stderr }));
  });
}

// ---------- unit: validation ----------
console.log('unit: inspectSchema');
{
  const good = inspectSchema('DT_TestAlpha.schema.json', readFileSync(fx('valid', 'DT_TestAlpha.schema.json'), 'utf8'));
  check('valid registry file passes', good.ok && good.format === 'registry', JSON.stringify(good.errors));

  const noProps = inspectSchema('DT_Broken.schema.json', readFileSync(fx('invalid-missing-properties', 'DT_Broken.schema.json'), 'utf8'));
  check('missing properties rejected', !noProps.ok && noProps.errors.some((e) => e.includes('"properties"')), JSON.stringify(noProps.errors));

  const badJson = inspectSchema('DT_Bad.schema.json', readFileSync(fx('invalid-json', 'DT_Bad.schema.json'), 'utf8'));
  check('invalid JSON rejected', !badJson.ok && badJson.errors[0].startsWith('invalid JSON'), JSON.stringify(badJson.errors));

  const mismatch = inspectSchema('DT_Mismatch.schema.json', readFileSync(fx('invalid-title', 'DT_Mismatch.schema.json'), 'utf8'));
  check('title/filename mismatch rejected', !mismatch.ok && mismatch.errors.some((e) => e.includes('does not match the filename stem')), JSON.stringify(mismatch.errors));

  const noTitle = inspectSchema('DT_X.schema.json', '{"$schema":"s","type":"object","properties":{}, "additionalProperties": false}');
  check('registry file without title rejected (not mistaken for raw)', !noTitle.ok && noTitle.format === 'registry' && noTitle.errors.some((e) => e.includes('"title"')), JSON.stringify(noTitle));

  const raw = inspectSchema('DT_RawFixture.schema.json', readFileSync(fx('generator-output', 'raw', 'DT_RawFixture.schema.json'), 'utf8'));
  check('generator raw format detected + passes', raw.ok && raw.format === 'raw', JSON.stringify(raw.errors));

  const rawBad = inspectSchema('DT_R.schema.json', '{"type":"object","additionalProperties":{"type":"object"}}');
  check('raw without field properties rejected', !rawBad.ok && rawBad.format === 'raw', JSON.stringify(rawBad.errors));
}

// ---------- unit: normalize + deep equal + blob sha ----------
console.log('unit: normalize / jsonDeepEqual / gitBlobSha');
{
  check('normalizeContent strips BOM+CRLF, single trailing LF', normalizeContent('﻿{"a":1}\r\n\r\n') === '{"a":1}\n\n'.replace(/\n*$/, '\n'));
  check('jsonDeepEqual ignores key order', jsonDeepEqual({ a: 1, b: [1, { c: 2, d: 3 }] }, { b: [1, { d: 3, c: 2 }], a: 1 }));
  check('jsonDeepEqual respects array order', !jsonDeepEqual([1, 2], [2, 1]));
  check('gitBlobSha matches git hash-object', gitBlobSha(Buffer.from('hello\n')) === 'ce013625030ba8dba906f756967f9e9ca394464a');
}

// ---------- unit: raw -> registry conversion ----------
console.log('unit: convertRawToRegistry');
{
  const rawJson = JSON.parse(readFileSync(fx('generator-output', 'raw', 'DT_RawFixture.schema.json'), 'utf8'));
  const enums = JSON.parse(readFileSync(fx('generator-output', 'enums.schema.json'), 'utf8'));
  const utility = JSON.parse(readFileSync(fx('generator-output', 'utility.schema.json'), 'utf8'));
  const { json, unresolvedRefs } = convertRawToRegistry(rawJson, 'DT_RawFixture.schema.json', { enums, utility }, {
    repo: 'Booyaka101/palschema-hub',
    registryPath: 'schemas/v1.0',
    palscVersion: '0.1.0',
  });
  check('title from filename', json.title === 'DT_RawFixture');
  check('$schema added', typeof json.$schema === 'string');
  check('$id points at registry path', json.$id?.includes('schemas/v1.0/DT_RawFixture.schema.json'), json.$id);
  check('row properties hoisted', !!json.properties?.Price && json.type === 'object');
  check('enum $ref inlined', Array.isArray(json.properties.Gender?.enum) && json.properties.Gender.enum.length === 3, JSON.stringify(json.properties.Gender));
  check('utility $ref inlined', typeof json.properties.IconPath?.pattern === 'string', JSON.stringify(json.properties.IconPath));
  check('unresolved ref becomes permissive + reported', unresolvedRefs.length === 1 && !('$ref' in json.properties.UnknownEnum), JSON.stringify({ unresolvedRefs, u: json.properties.UnknownEnum }));
  check('$Filters allowed', !!json.properties.$Filters);
  check('additionalProperties false', json.additionalProperties === false);
  const rt = inspectSchema('DT_RawFixture.schema.json', JSON.stringify(json));
  check('converted schema passes registry validation', rt.ok && rt.format === 'registry', JSON.stringify(rt.errors));
}

// ---------- CLI exit codes (network pointed at a dead port) ----------
console.log('cli: exit codes');
{
  const palsc = path.join(root, 'bin', 'palsc.mjs');

  let r = await run([palsc, 'collect', '--dir', fx('invalid-missing-properties'), '--submit']);
  check('invalid schema: exit 1', r.code === 1, `code=${r.code}`);
  check('invalid schema: names file + rule', r.stderr.includes('DT_Broken.schema.json') && r.stderr.includes('"properties"'), r.stderr);
  check('invalid schema: fails BEFORE touching GitHub', !r.all.includes('GitHub'), r.all);

  r = await run([palsc, 'collect', '--dir', fx('invalid-json'), '--submit']);
  check('invalid JSON: exit 1 with message', r.code === 1 && r.stderr.includes('invalid JSON'), r.all);

  r = await run([palsc, 'collect', '--dir', fx('no-schemas'), '--submit']);
  check('no schema files: exit 1', r.code === 1 && r.stderr.includes('no DT_*.schema.json'), r.all);

  r = await run([palsc, 'collect', '--dir', fx('valid')]);
  check('valid dir: validation passes, then (dead) network is attempted', r.code === 1 && r.all.includes('Validated 2 schema file(s)') && r.all.includes('Could not reach GitHub API'), r.all);

  r = await run([palsc, 'validate', '--dir', fx('valid')]);
  check('palsc validate (registry): exit 0', r.code === 0 && r.stdout.includes('2 schema file(s) valid'), r.all);

  r = await run([palsc, 'validate', '--dir', fx('generator-output', 'raw')]);
  check('palsc validate (generator raw): exit 0', r.code === 0 && r.stdout.includes('generator raw format'), r.all);

  r = await run([palsc, '--help']);
  check('--help: exit 0', r.code === 0 && r.stdout.includes('palsc collect'), `code=${r.code}`);

  r = await run([palsc, 'collect']);
  check('missing --dir: exit 1', r.code === 1 && r.stderr.includes('--dir is required'), r.all);
}

// ---------- hub CI validator ----------
console.log('hub: validate-schemas.js');
{
  const hubValidator = path.join(root, 'hub', 'scripts', 'validate-schemas.js');

  let r = await run([hubValidator, fx('valid')]);
  check('hub validator: valid tree exits 0', r.code === 0 && r.stdout.includes('2/2 schema files valid'), r.all);

  r = await run([hubValidator, fx('invalid-missing-properties')]);
  check('hub validator: invalid tree exits 1', r.code === 1 && r.stderr.includes('missing required top-level key "properties"'), r.all);

  r = await run([hubValidator, fx('no-schemas')]);
  check('hub validator: empty tree exits 1', r.code === 1, r.all);
}

// ---------- unit: catalog index updates ----------
console.log('unit: indexes');
{
  const alpha = JSON.parse(readFileSync(fx('valid', 'DT_TestAlpha.schema.json'), 'utf8'));
  check('parseSchemaMeta counts fields, defaults meta', jsonDeepEqual(parseSchemaMeta(alpha), { rowStruct: '', fields: 2, rows: 0, source: '' }));
  const withComment = { $comment: 'palschema-hub | rowStruct=PalX | rows=3 | source=palschema-schema-generator', properties: { A: {} } };
  check('parseSchemaMeta reads $comment pairs', jsonDeepEqual(parseSchemaMeta(withComment), { rowStruct: 'PalX', fields: 1, rows: 3, source: 'palschema-schema-generator' }));

  const root0 = {
    versions: ['1.0'],
    schemas: { '1.0': ['DT_Existing'] },
    tables: { '1.0': { DT_Existing: { rowStruct: 'X', fields: 1, rows: 0, source: 's' } } },
    generatedAt: '2026-01-01T00:00:00.000Z',
  };
  const NOW = '2026-07-24T00:00:00.000Z';
  const { rootIndex } = applySubmission(root0, '1.0', [
    { table: 'DT_TestBeta', json: alpha },
    { table: 'DT_TestAlpha', json: alpha },
  ], NOW);
  check('root index: tables added sorted, existing kept', jsonDeepEqual(rootIndex.schemas['1.0'], ['DT_Existing', 'DT_TestAlpha', 'DT_TestBeta']));
  check('root index: meta recorded for new tables', rootIndex.tables['1.0'].DT_TestAlpha.fields === 2 && rootIndex.tables['1.0'].DT_Existing.rowStruct === 'X');
  check('root index: generatedAt bumped', rootIndex.generatedAt === NOW && root0.generatedAt === '2026-01-01T00:00:00.000Z');
  check('root index: source preserved from existing entry', rootIndex.tables['1.0'].DT_Existing.source === 's');

  const fresh = applySubmission(null, '2.0', [{ table: 'DT_New', json: alpha }], NOW);
  check('missing index bootstrapped', fresh.rootIndex.versions.includes('2.0') && jsonDeepEqual(fresh.rootIndex.schemas['2.0'], ['DT_New']));

  // Numeric version ordering (1.2 < 1.10) and .note preservation (hub check-index.mjs parity)
  check('cmpVersions sorts 1.2 before 1.10', cmpVersions('1.2', '1.10') < 0 && cmpVersions('1.10', '1.2') > 0 && cmpVersions('1.0', '1.0.0') === 0);
  const noteV1 = { text: 'Row keys are counters', source: 'paldex FModel dump' };
  const noteV2 = { text: 'Updated note text', source: 'updated dump' };
  const notedRoot = {
    versions: ['1.2', '1.0'],
    schemas: { '1.0': ['DT_ItemLotteryDataTable'], '1.2': ['DT_ItemLotteryDataTable'] },
    tables: {
      '1.0': { DT_ItemLotteryDataTable: { rowStruct: 'PalLottery', fields: 1, rows: 10, source: 's', note: noteV1 } },
      '1.2': { DT_ItemLotteryDataTable: { rowStruct: 'PalLottery', fields: 1, rows: 10, source: 's', note: noteV2 } },
    },
    generatedAt: '2026-01-01T00:00:00.000Z',
  };
  const updatedSameVer = applySubmission(notedRoot, '1.0', [
    { table: 'DT_ItemLotteryDataTable', json: alpha },
    { table: 'DT_Unnoted', json: alpha },
  ], NOW);
  check('root index: existing version update preserves its own .note', jsonDeepEqual(updatedSameVer.rootIndex.tables['1.0'].DT_ItemLotteryDataTable.note, noteV1));
  check('root index: unnoted table does not gain .note', !('note' in updatedSameVer.rootIndex.tables['1.0'].DT_Unnoted));
  updatedSameVer.rootIndex.tables['1.0'].DT_ItemLotteryDataTable.note.text = 'mutated';
  check('root index: preserved .note is cloned (input unchanged)', notedRoot.tables['1.0'].DT_ItemLotteryDataTable.note.text === 'Row keys are counters');

  const addedNewVer = applySubmission(notedRoot, '1.10', [
    { table: 'DT_ItemLotteryDataTable', json: alpha },
  ], NOW);
  check('root index: versions sorted numerically (1.0, 1.2, 1.10)', jsonDeepEqual(addedNewVer.rootIndex.versions, ['1.0', '1.2', '1.10']), JSON.stringify(addedNewVer.rootIndex.versions));
  check('root index: new version inherits newest existing .note and retains v1.0 note', jsonDeepEqual(addedNewVer.rootIndex.tables['1.10'].DT_ItemLotteryDataTable.note, noteV2) && jsonDeepEqual(addedNewVer.rootIndex.tables['1.0'].DT_ItemLotteryDataTable.note, noteV1), JSON.stringify(addedNewVer.rootIndex.tables));
}

// ---------- mock GitHub API: full submit flow, offline ----------
console.log('mock api: full submit flow');
{
  const palsc = path.join(root, 'bin', 'palsc.mjs');
  const b64 = (o) => Buffer.from(JSON.stringify(o, null, 2) + '\n', 'utf8').toString('base64');
  const rootIndex0 = {
    versions: ['1.0'],
    schemas: { '1.0': ['DT_Existing'] },
    tables: { '1.0': { DT_Existing: { rowStruct: 'X', fields: 1, rows: 0, source: 's' } } },
    generatedAt: '2026-01-01T00:00:00.000Z',
  };
  // Scenario toggled per run:
  //   'new'          — token has push access, registry lists an unrelated file
  //   'unchanged'    — registry lists the fixtures with their exact blob SHAs
  //   'fork'         — no push access: fork t/hub as contrib/hub, PR from the fork
  //   'fork-pending' — no push access + an open fork PR already carries the files
  let scenario = 'new';
  const fixtureSha = (name) => gitBlobSha(Buffer.from(normalizeContent(readFileSync(fx('valid', name), 'utf8')), 'utf8'));
  const fixtureListing = () => [
    { name: 'DT_TestAlpha.schema.json', type: 'file', sha: fixtureSha('DT_TestAlpha.schema.json') },
    { name: 'DT_TestBeta.schema.json', type: 'file', sha: fixtureSha('DT_TestBeta.schema.json') },
  ];
  const puts = [];
  const posts = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const { pathname } = new URL(req.url, 'http://x');
      const send = (code, obj) => {
        res.writeHead(code, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(obj));
      };
      const putMatch = req.method === 'PUT' && /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(pathname);
      if (putMatch) {
        puts.push({ repo: putMatch[1], path: putMatch[2], body: JSON.parse(body) });
        return send(201, {});
      }
      if (req.method === 'POST') {
        posts.push({ path: pathname, body: body ? JSON.parse(body) : null });
        if (pathname === '/repos/t/hub/pulls') return send(201, { html_url: 'https://example.test/pr/77', number: 77 });
        if (pathname === '/repos/t/hub/forks') return send(202, { full_name: 'contrib/hub', owner: { login: 'contrib' } });
        return send(201, {});
      }
      switch (pathname) {
        case '/repos/t/hub':
          return send(200, {
            default_branch: 'main',
            permissions: { push: !scenario.startsWith('fork'), pull: true },
          });
        case '/user':
          return send(200, { login: 'contrib' });
        case '/repos/t/hub/contents/schemas':
          return send(200, [{ name: 'v1.0', type: 'dir' }, { name: 'index.json', type: 'file', sha: 'zz' }]);
        case '/repos/t/hub/contents/schemas/v1.0':
          return send(
            200,
            scenario === 'unchanged'
              ? fixtureListing()
              : [{ name: 'DT_Existing.schema.json', type: 'file', sha: 'ee' }]
          );
        case '/repos/contrib/hub/contents/schemas/v1.0':
          // Only queried by the pending-PR dedup check (?ref=<branch>).
          return send(200, fixtureListing());
        case '/repos/t/hub/pulls':
          return send(
            200,
            scenario === 'fork-pending'
              ? [{
                  number: 5,
                  html_url: 'https://example.test/pr/5',
                  head: { ref: 'schema-submission-20260101000000-ab', repo: { full_name: 'contrib/hub' } },
                }]
              : []
          );
        case '/repos/t/hub/git/ref/heads/main':
          return send(200, { object: { sha: 'a'.repeat(40) } });
        case '/repos/contrib/hub/git/ref/heads/main':
          return send(200, { object: { sha: 'b'.repeat(40) } });
        case '/repos/t/hub/contents/index.json':
        case '/repos/contrib/hub/contents/index.json':
          return send(200, { content: b64(rootIndex0), sha: 'r0' });
        default:
          return send(404, { message: `mock: no route for ${req.method} ${pathname}` });
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { PALSC_API_BASE: base, GH_TOKEN: 'mock-token' };

  let r = await run([palsc, 'collect', '--dir', fx('valid'), '--repo', 't/hub', '--submit'], env);
  check('mock submit: exit 0 + PR URL printed', r.code === 0 && r.stdout.includes('PR created: https://example.test/pr/77'), r.all);
  const putPaths = puts.map((p) => p.path).sort();
  check('mock submit: schemas + index.json pushed (no schemas/index.json)', jsonDeepEqual(putPaths, ['index.json', 'schemas/v1.0/DT_TestAlpha.schema.json', 'schemas/v1.0/DT_TestBeta.schema.json']), JSON.stringify(putPaths));
  check('mock submit: schema PUTs target the new branch', puts.every((p) => p.body.branch.startsWith('schema-submission-')), JSON.stringify(puts.map((p) => p.body.branch)));
  const rootPut = JSON.parse(Buffer.from(puts.find((p) => p.path === 'index.json').body.content, 'base64').toString('utf8'));
  check('mock submit: root index gains both tables', jsonDeepEqual(rootPut.schemas['1.0'], ['DT_Existing', 'DT_TestAlpha', 'DT_TestBeta']) && rootPut.tables['1.0'].DT_TestAlpha.fields === 2, JSON.stringify(rootPut.schemas));
  check('mock submit: index.json PUT carries existing sha', puts.find((p) => p.path === 'index.json').body.sha === 'r0');
  const branchPost = posts.find((p) => p.path === '/repos/t/hub/git/refs');
  check('mock submit: branch created from main sha', branchPost.body.ref.startsWith('refs/heads/schema-submission-') && branchPost.body.sha === 'a'.repeat(40), JSON.stringify(branchPost));
  const prPost = posts.find((p) => p.path === '/repos/t/hub/pulls');
  check('mock submit: PR title + catalog note in body', prPost.body.title === 'chore: add/update 2 schemas from Schema Generator' && prPost.body.body.includes('Also updates `index.json`'), JSON.stringify(prPost?.body.title));
  check('mock submit: push access -> no fork, same-repo head', !posts.some((p) => p.path.endsWith('/forks')) && puts.every((p) => p.repo === 't/hub') && !prPost.body.head.includes(':'), JSON.stringify(prPost.body.head));

  scenario = 'unchanged';
  puts.length = 0;
  posts.length = 0;
  r = await run([palsc, 'collect', '--dir', fx('valid'), '--repo', 't/hub', '--submit'], env);
  check('mock unchanged: Registry already up to date, exit 0', r.code === 0 && r.stdout.includes('Registry already up to date'), r.all);
  check('mock unchanged: nothing written', puts.length === 0 && posts.length === 0, JSON.stringify({ puts, posts }));

  // No push access: the same submission must go through an automatic fork.
  scenario = 'fork';
  puts.length = 0;
  posts.length = 0;
  r = await run([palsc, 'collect', '--dir', fx('valid'), '--repo', 't/hub', '--submit'], env);
  check('mock fork: exit 0 + PR URL printed', r.code === 0 && r.stdout.includes('PR created: https://example.test/pr/77'), r.all);
  check('mock fork: announces the fork path', r.stdout.includes('No push access to t/hub as @contrib') && r.stdout.includes('Fork ready: contrib/hub'), r.stdout);
  check('mock fork: fork created on upstream', posts.some((p) => p.path === '/repos/t/hub/forks'), JSON.stringify(posts.map((p) => p.path)));
  const syncPost = posts.find((p) => p.path === '/repos/contrib/hub/merge-upstream');
  check('mock fork: fork synced with upstream main', syncPost?.body?.branch === 'main', JSON.stringify(syncPost));
  const forkBranchPost = posts.find((p) => p.path === '/repos/contrib/hub/git/refs');
  check('mock fork: branch created on the fork from its sha', forkBranchPost?.body.ref.startsWith('refs/heads/schema-submission-') && forkBranchPost.body.sha === 'b'.repeat(40), JSON.stringify(forkBranchPost));
  check('mock fork: no branch created on upstream', !posts.some((p) => p.path === '/repos/t/hub/git/refs'), JSON.stringify(posts.map((p) => p.path)));
  check('mock fork: all content pushed to the fork', puts.length === 3 && puts.every((p) => p.repo === 'contrib/hub'), JSON.stringify(puts.map((p) => `${p.repo}/${p.path}`)));
  const forkPrPost = posts.find((p) => p.path === '/repos/t/hub/pulls');
  check('mock fork: PR opened on upstream with owner:branch head', forkPrPost?.body.head.startsWith('contrib:schema-submission-') && forkPrPost.body.base === 'main', JSON.stringify(forkPrPost?.body.head));

  // An open fork PR already carrying these exact files must short-circuit.
  scenario = 'fork-pending';
  puts.length = 0;
  posts.length = 0;
  r = await run([palsc, 'collect', '--dir', fx('valid'), '--repo', 't/hub', '--submit'], env);
  check('mock fork-pending: dedups against open fork PR, exit 0', r.code === 0 && r.stdout.includes('already pending in PR #5'), r.all);
  check('mock fork-pending: nothing written, no fork created', puts.length === 0 && posts.length === 0, JSON.stringify({ puts, posts: posts.map((p) => p.path) }));
  server.close();
}

// Helper to synthesize a UE5 .usmap v4 buffer (optionally versioned and compressed).
function buildSyntheticUsmap({
  enums = [],
  structs = [],
  versioning = null,
  compression = 0,
  compressedPayload = null,
  compressedSize = null,
  decompressedSize = null,
} = {}) {
  const names = [];
  const nameIdx = (s) => {
    if (s == null) return -1;
    let i = names.indexOf(s);
    if (i < 0) {
      i = names.length;
      names.push(s);
    }
    return i;
  };
  for (const e of enums) {
    nameIdx(e.name);
    for (const m of e.values) nameIdx(m.name);
  }
  const collectTypeNames = (t) => {
    if (t.enum) nameIdx(t.enum);
    if (t.struct) nameIdx(t.struct);
    if (t.inner) collectTypeNames(t.inner);
    if (t.value) collectTypeNames(t.value);
  };
  for (const s of structs) {
    nameIdx(s.name);
    if (s.super) nameIdx(s.super);
    for (const p of s.props) {
      nameIdx(p.name);
      collectTypeNames(p);
    }
  }

  const TYPE_IDS = {
    ByteProperty: 0, BoolProperty: 1, IntProperty: 2, FloatProperty: 3, ObjectProperty: 4,
    NameProperty: 5, DoubleProperty: 7, ArrayProperty: 8, StructProperty: 9, StrProperty: 10,
    MapProperty: 24, SetProperty: 25, EnumProperty: 26,
  };
  const makeWriter = () => {
    const parts = [];
    const u8 = (v) => { const b = Buffer.alloc(1); b[0] = v; parts.push(b); };
    const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); parts.push(b); };
    const i32 = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); parts.push(b); };
    const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v, 0); parts.push(b); };
    const i64 = (v) => { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v), 0); parts.push(b); };
    return { parts, u8, u16, i32, u32, i64, raw: (b) => parts.push(b) };
  };

  const body = makeWriter();
  const writeType = (t) => {
    body.u8(TYPE_IDS[t.type]);
    if (t.type === 'EnumProperty') { writeType(t.inner); body.i32(nameIdx(t.enum)); }
    else if (t.type === 'StructProperty') body.i32(nameIdx(t.struct));
    else if (t.type === 'ArrayProperty' || t.type === 'SetProperty') writeType(t.inner);
    else if (t.type === 'MapProperty') { writeType(t.inner); writeType(t.value); }
  };

  body.u32(names.length);
  for (const n of names) {
    const nb = Buffer.from(n, 'utf8');
    body.u16(nb.length);
    body.raw(nb);
  }

  body.u32(enums.length);
  for (const e of enums) {
    body.i32(nameIdx(e.name));
    body.u16(e.values.length);
    for (const m of e.values) {
      body.i64(m.value);
      body.i32(nameIdx(m.name));
    }
  }

  body.u32(structs.length);
  for (const s of structs) {
    body.i32(nameIdx(s.name));
    body.i32(nameIdx(s.super ?? null));
    body.u16(s.propCount ?? s.props.length);
    body.u16(s.props.length);
    for (const p of s.props) {
      body.u16(p.index);
      body.u8(p.arraySize ?? 1);
      body.i32(nameIdx(p.name));
      writeType(p);
    }
  }

  const rawBody = Buffer.concat(body.parts);
  let payload = rawBody;
  if (compressedPayload !== null) {
    payload = compressedPayload;
  } else if (compression === 2) {
    payload = zlib.brotliCompressSync(rawBody);
  } else if (compression === 3 && typeof zlib.zstdCompressSync === 'function') {
    payload = zlib.zstdCompressSync(rawBody);
  }

  const hdr = makeWriter();
  hdr.u16(0x30c4); // magic
  hdr.u8(4); // version 4 (LongFName + LargeEnums)
  if (versioning) {
    hdr.i32(1); // hasVersioning = true
    hdr.i32(versioning.fileVersionUE4 ?? 522);
    hdr.i32(versioning.fileVersionUE5 ?? 1009);
    const cvs = versioning.customVersions || [];
    hdr.u32(cvs.length);
    for (const cv of cvs) {
      hdr.raw(Buffer.from(cv.guid, 'hex'));
      hdr.i32(cv.version);
    }
    hdr.u32(versioning.netCL ?? 0);
  } else {
    hdr.i32(0); // hasVersioning = false
  }
  hdr.u8(compression);
  hdr.u32(compressedSize ?? (compression === 0 ? 0 : payload.length));
  hdr.u32(decompressedSize ?? (compression === 0 ? 0 : rawBody.length));
  hdr.raw(payload);
  return Buffer.concat(hdr.parts);
}

function expectThrows(fn, re) {
  try {
    fn();
    return { ok: false, msg: 'did not throw' };
  } catch (e) {
    return { ok: re.test(e.message), msg: e.message };
  }
}

// ---------- unit + CLI: snapshot-diff ----------
console.log('unit: snapshot-diff (UE4SS 4.0.0 headers, .usmap, Steam buildid, atomic payload)');
{
  const work = mkdtempSync(path.join(tmpdir(), 'palsc-snap-'));
  try {
    const hdrV1 = path.join(work, 'hdr-v1');
    const hdrV2 = path.join(work, 'hdr-v2');
    mkdirSync(hdrV1, { recursive: true });
    mkdirSync(hdrV2, { recursive: true });

    // Steam appmanifest pinning buildid automatically in hdr-v2
    writeFileSync(
      path.join(work, 'appmanifest_1623730.acf'),
      '"AppState"\n{\n\t"appid"\t\t"1623730"\n\t"name"\t\t"Palworld"\n\t"StateFlags"\t\t"4"\n\t"buildid"\t\t"25900111"\n}\n'
    );
    const acf = parseSteamManifest(path.join(work, 'appmanifest_1623730.acf'));
    check('parseSteamManifest reads buildid + appid', acf?.buildid === '25900111' && acf?.appid === '1623730', JSON.stringify(acf));

    // UE4SS 4.0.0 CXXHeaderDump v1 (with inheritance, enum, padding, bitfield)
    writeFileSync(
      path.join(hdrV1, 'Pal.hpp'),
      `enum class EPalElementType : uint8 {
        None = 0,
        Normal = 1,
        Fire = 2,
        EPalElementType_MAX = 3,
      };
      struct FPalBaseRow : public FTableRowBase {
        FName RowId; // 0x0008 (size: 0x8)
      };
      struct FPalCharacterParameterDatabaseRow : public FPalBaseRow {
        int32 HP; // 0x0010 (size: 0x4)
        FName OverridePartnerSkillTextID; // 0x0014 (size: 0x8)
        uint8 bIsBoss : 1; // 0x001C (size: 0x1)
        char padding_0x001D[0x3]; // 0x001D (size: 0x3)
        EPalElementType ElementType1; // 0x0020 (size: 0x1)
      };
      struct FPalDeprecatedRow : public FTableRowBase {
        int32 Legacy;
      };
      `
    );
    writeFileSync(
      path.join(hdrV2, 'Pal.hpp'),
      `enum class EPalElementType : uint8 {
        None = 0,
        Normal = 1,
        Fire = 2,
        Water = 3,
        EPalElementType_MAX = 4,
      };
      enum class EPalNewEnum : uint8 {
        Alpha = 0,
      };
      struct FPalBaseRow : public FTableRowBase {
        FName RowId; // 0x0008 (size: 0x8)
      };
      struct FPalCharacterParameterDatabaseRow : public FPalBaseRow {
        int32 Hp; // 0x0010 (size: 0x4)
        FName OverridePartnerSkillNameTextID; // 0x0014 (size: 0x8)
        uint8 bIsBoss : 1; // 0x001C (size: 0x1)
        EPalElementType ElementType1; // 0x0020 (size: 0x1)
        float BonusScale; // 0x0024 (size: 0x4)
      };
      struct FPalNewFeatureRow : public FTableRowBase {
        bool bEnabled;
      };
      `
    );
    const tableMapPath = path.join(work, 'table-map.json');
    writeFileSync(
      tableMapPath,
      JSON.stringify({
        DT_PalMonsterParameter: 'PalCharacterParameterDatabaseRow',
        DT_UnchangedTable: 'PalBaseRow',
      })
    );

    const s1 = loadSnapshot(hdrV1, { buildid: '25246127', version: '1.0.5', tableMap: tableMapPath });
    const s2 = loadSnapshot(hdrV2, { version: '1.1.0', tableMap: tableMapPath });
    check('header dump v1 parsed inheritance + skipped padding', s1.structs.PalCharacterParameterDatabaseRow?.RowId === 'FName' && !('padding_0x001D' in s1.structs.PalCharacterParameterDatabaseRow), JSON.stringify(s1.structs.PalCharacterParameterDatabaseRow));
    check('header dump v2 auto-discovered Steam buildid from appmanifest', s2.buildid === '25900111', s2.buildid);
    check('enum MAX sentinel stripped', !('EPalElementType_MAX' in s1.enums.EPalElementType), JSON.stringify(s1.enums.EPalElementType));

    const diff = diffSnapshots(s1, s2);
    check('diff detects changed struct + added/removed structs', !!diff.structs.PalCharacterParameterDatabaseRow && jsonDeepEqual(diff.structsAdded, ['PalNewFeatureRow']) && jsonDeepEqual(diff.structsRemoved, ['PalDeprecatedRow']), JSON.stringify({ added: diff.structsAdded, removed: diff.structsRemoved }));
    const charDiff = diff.structs.PalCharacterParameterDatabaseRow;
    check('diff detects high-confidence rename (HP -> Hp)', charDiff.renames.some((r) => r.from === 'HP' && r.to === 'Hp' && r.confidence === 'high'), JSON.stringify(charDiff.renames));
    check('diff detects medium-confidence rename (OverridePartnerSkillTextID -> OverridePartnerSkillNameTextID)', charDiff.renames.some((r) => r.from === 'OverridePartnerSkillTextID' && r.to === 'OverridePartnerSkillNameTextID' && r.confidence === 'medium'), JSON.stringify(charDiff.renames));
    check('diff detects enum member addition + new enum', diff.enums.EPalElementType?.added?.[0]?.name === 'Water' && jsonDeepEqual(diff.enumsAdded, ['EPalNewEnum']), JSON.stringify({ enums: diff.enums, added: diff.enumsAdded }));
    check('diff rolls up affected + unchanged DataTables', diff.affectedTables.DT_PalMonsterParameter === 'PalCharacterParameterDatabaseRow' && diff.unchangedTables.includes('DT_UnchangedTable') && !!diff.dataTables.DT_PalMonsterParameter, JSON.stringify({ affected: diff.affectedTables, unchanged: diff.unchangedTables }));

    const payload = buildHubPrPayload(s1, s2, diff, { nowIso: '2026-12-20T00:00:00.000Z' });
    check('atomic payload contains structs + diffs json + diffs md', jsonDeepEqual(payload.files.map((f) => f.path), ['structs/1.1.0.json', 'diffs/1.0.5..1.1.0.json', 'diffs/1.0.5..1.1.0.md']), JSON.stringify(payload.files.map((f) => f.path)));
    const md = renderDiffMarkdown(diff);
    check('rendered markdown has no em dashes and mentions buildid', !md.includes('\u2014') && md.includes('25900111') && md.includes('OverridePartnerSkillNameTextID'), md);

    // .usmap v4 binary parsing + cross-format diffing
    const usmap1Path = path.join(work, 'v1.usmap');
    const usmap2Path = path.join(work, 'v2.usmap');
    writeFileSync(
      usmap1Path,
      buildSyntheticUsmap({
        enums: [{ name: 'EPalRarity', values: [{ name: 'Common', value: 0 }, { name: 'Rare', value: 1 }] }],
        structs: [
          { name: 'PalBase', props: [{ index: 0, name: 'Id', type: 'NameProperty' }] },
          {
            name: 'PalItemData',
            super: 'PalBase',
            propCount: 3,
            props: [
              { index: 0, name: 'Price', type: 'IntProperty' },
              { index: 1, name: 'Rarity', type: 'EnumProperty', inner: { type: 'ByteProperty' }, enum: 'EPalRarity' },
              { index: 2, name: 'Tags', type: 'ArrayProperty', inner: { type: 'NameProperty' } },
            ],
          },
        ],
      })
    );
    writeFileSync(
      usmap2Path,
      buildSyntheticUsmap({
        enums: [{ name: 'EPalRarity', values: [{ name: 'Common', value: 0 }, { name: 'Rare', value: 1 }, { name: 'Mythic', value: 2 }] }],
        structs: [
          { name: 'PalBase', props: [{ index: 0, name: 'Id', type: 'NameProperty' }] },
          {
            name: 'PalItemData',
            super: 'PalBase',
            propCount: 4,
            props: [
              { index: 0, name: 'Price', type: 'FloatProperty' },
              { index: 1, name: 'Rarity', type: 'EnumProperty', inner: { type: 'ByteProperty' }, enum: 'EPalRarity' },
              { index: 2, name: 'Tags', type: 'ArrayProperty', inner: { type: 'NameProperty' } },
              { index: 3, name: 'bTradeable', type: 'BoolProperty' },
            ],
          },
        ],
      })
    );
    const parsedUsmap = parseUsmapBuffer(readFileSync(usmap1Path));
    check('.usmap v4 parser flattens super struct + formats C++ types', parsedUsmap.structs.PalItemData?.Id === 'FName' && parsedUsmap.structs.PalItemData?.Tags === 'TArray<FName>' && parsedUsmap.structs.PalItemData?.Rarity === 'EPalRarity', JSON.stringify(parsedUsmap.structs.PalItemData));

    const us1 = loadSnapshot(usmap1Path, { buildid: '25246127', version: '1.0.5' });
    const us2 = loadSnapshot(usmap2Path, { buildid: '25900111', version: '1.1.0' });
    const usDiff = diffSnapshots(us1, us2);
    check('.usmap diff detects retyped field (int32 -> float), added bool, and added enum value', usDiff.structs.PalItemData?.retyped?.[0]?.from === 'int32' && usDiff.structs.PalItemData?.retyped?.[0]?.to === 'float' && usDiff.structs.PalItemData?.added?.[0]?.field === 'bTradeable' && usDiff.enums.EPalRarity?.added?.[0]?.name === 'Mythic', JSON.stringify(usDiff));

    // Versioned + compressed .usmap v4 (Brotli, Zstd, Oodle hook, and header/bounds errors)
    const v2Schema = {
      enums: [{ name: 'EPalRarity', values: [{ name: 'Common', value: 0 }, { name: 'Rare', value: 1 }, { name: 'Mythic', value: 2 }] }],
      structs: [
        { name: 'PalBase', props: [{ index: 0, name: 'Id', type: 'NameProperty' }] },
        {
          name: 'PalItemData',
          super: 'PalBase',
          propCount: 4,
          props: [
            { index: 0, name: 'Price', type: 'FloatProperty' },
            { index: 1, name: 'Rarity', type: 'EnumProperty', inner: { type: 'ByteProperty' }, enum: 'EPalRarity' },
            { index: 2, name: 'Tags', type: 'ArrayProperty', inner: { type: 'NameProperty' } },
            { index: 3, name: 'bTradeable', type: 'BoolProperty' },
          ],
        },
      ],
    };
    const sampleVersioning = {
      fileVersionUE4: 522,
      fileVersionUE5: 1009,
      customVersions: [
        { guid: '00112233445566778899aabbccddeeff', version: 42 },
        { guid: 'ffeeddccbbaa99887766554433221100', version: 7 },
      ],
      netCL: 123456,
    };
    const brotliVersionedBuf = buildSyntheticUsmap({ ...v2Schema, versioning: sampleVersioning, compression: 2 });
    const parsedBrotli = parseUsmapBuffer(brotliVersionedBuf);
    check('.usmap v4 versioned + Brotli decodes structs, enums, and versioning metadata', parsedBrotli.compression === 2 && parsedBrotli.versioning?.fileVersionUE5 === 1009 && parsedBrotli.versioning?.customVersions?.length === 2 && parsedBrotli.versioning?.customVersions[0].guid === '00112233445566778899aabbccddeeff' && parsedBrotli.versioning?.netCL === 123456 && parsedBrotli.structs.PalItemData?.bTradeable === 'bool' && parsedBrotli.enums.EPalRarity?.Mythic === 2, JSON.stringify(parsedBrotli));

    const brotliPath = path.join(work, 'new_brotli_versioned.usmap');
    writeFileSync(brotliPath, brotliVersionedBuf);

    // Zstd (native on Node 22.15+/23.8+/24+, actionable error on older Node)
    if (typeof zlib.zstdDecompressSync === 'function') {
      const zstdBuf = buildSyntheticUsmap({ ...v2Schema, versioning: sampleVersioning, compression: 3 });
      const parsedZstd = parseUsmapBuffer(zstdBuf);
      check('.usmap v4 versioned + Zstd decodes cleanly', parsedZstd.compression === 3 && parsedZstd.structs.PalItemData?.Price === 'float' && parsedZstd.enums.EPalRarity?.Mythic === 2, JSON.stringify(parsedZstd));
      const zstdPayload = zlib.zstdCompressSync(buildSyntheticUsmap(v2Schema).subarray(16));
      const zstdBadSize = buildSyntheticUsmap({ ...v2Schema, compression: 3, compressedPayload: zstdPayload, compressedSize: zstdPayload.length, decompressedSize: 12 });
      const zstdErr = expectThrows(() => parseUsmapBuffer(zstdBadSize), /decompressed size mismatch/i);
      check('.usmap v4 Zstd rejects decompressedSize smaller than actual output', zstdErr.ok, zstdErr.msg);
    } else {
      const zstdStub = buildSyntheticUsmap({ ...v2Schema, compression: 3, compressedPayload: Buffer.from('stub'), compressedSize: 4, decompressedSize: 16 });
      const err = expectThrows(() => parseUsmapBuffer(zstdStub), /22\.15|zstdDecompressSync/);
      check('.usmap v4 Zstd on older Node throws actionable version error', err.ok, err.msg);
    }

    // Error / boundary edge cases
    const truncatedBuf = brotliVersionedBuf.subarray(0, brotliVersionedBuf.length - 4);
    let err = expectThrows(() => parseUsmapBuffer(truncatedBuf), /truncated compressed payload/i);
    check('.usmap rejects truncated compressed payload', err.ok, err.msg);

    const rawV2Payload = buildSyntheticUsmap(v2Schema).subarray(16);
    const brotliPayload = zlib.brotliCompressSync(rawV2Payload);
    const badLargerDecomp = buildSyntheticUsmap({ ...v2Schema, compression: 2, compressedPayload: brotliPayload, compressedSize: brotliPayload.length, decompressedSize: rawV2Payload.length + 10 });
    err = expectThrows(() => parseUsmapBuffer(badLargerDecomp), /decompressed size mismatch/i);
    check('.usmap rejects decompressedSize larger than actual output', err.ok, err.msg);

    const badSmallerDecomp = buildSyntheticUsmap({ ...v2Schema, compression: 2, compressedPayload: brotliPayload, compressedSize: brotliPayload.length, decompressedSize: rawV2Payload.length - 5 });
    err = expectThrows(() => parseUsmapBuffer(badSmallerDecomp), /decompressed size mismatch/i);
    check('.usmap rejects decompressedSize smaller than actual output', err.ok, err.msg);

    const badZeroComp = buildSyntheticUsmap({ ...v2Schema, compression: 2, compressedPayload: Buffer.alloc(0), compressedSize: 0, decompressedSize: 16 });
    err = expectThrows(() => parseUsmapBuffer(badZeroComp), /zero size/i);
    check('.usmap rejects zero compressedSize on compressed method', err.ok, err.msg);

    const badMethod = buildSyntheticUsmap({ ...v2Schema, compression: 99, compressedPayload: Buffer.from([1, 2, 3, 4]), compressedSize: 4, decompressedSize: 4 });
    err = expectThrows(() => parseUsmapBuffer(badMethod), /unsupported .usmap compression method 99/i);
    check('.usmap rejects unsupported compression method 99', err.ok, err.msg);

    const prevOozEnv = process.env.PALSC_OOZ_BIN;
    delete process.env.PALSC_OOZ_BIN;
    try {
      const oodleStub = buildSyntheticUsmap({ ...v2Schema, compression: 1, compressedPayload: Buffer.from('fake'), compressedSize: 4, decompressedSize: rawV2Payload.length });
      err = expectThrows(() => parseUsmapBuffer(oodleStub), /--ooz-bin/);
      check('.usmap Oodle method 1 without --ooz-bin throws actionable error', err.ok, err.msg);

      const badOoz = path.join(work, 'missing-ooz-bin');
      err = expectThrows(() => parseUsmapBuffer(oodleStub, { oozBin: badOoz }), /missing-ooz-bin/);
      check('.usmap Oodle method 1 reports failing --ooz-bin path', err.ok, err.msg);

      process.env.PALSC_OOZ_BIN = badOoz;
      err = expectThrows(() => parseUsmapBuffer(oodleStub), /missing-ooz-bin/);
      check('.usmap Oodle method 1 reads PALSC_OOZ_BIN env fallback', err.ok, err.msg);
      delete process.env.PALSC_OOZ_BIN;

      if (process.platform !== 'win32') {
        const mockOoz = path.join(work, 'mock-ooz');
        writeFileSync(
          mockOoz,
          `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const [inp, job] = process.argv.slice(2);
const lines = readFileSync(job, 'utf8').trim().split('\\n');
const out = lines[0].slice(5);
const [off, csize, usize] = lines[1].split(/\\s+/).map(Number);
const data = readFileSync(inp).subarray(off, off + csize);
if (data.length !== csize || usize !== data.length) process.exit(2);
writeFileSync(out, data);
`
        );
        chmodSync(mockOoz, 0o755);
        const oodleEcho = buildSyntheticUsmap({ ...v2Schema, compression: 1, compressedPayload: rawV2Payload, compressedSize: rawV2Payload.length, decompressedSize: rawV2Payload.length });
        const parsedOodle = parseUsmapBuffer(oodleEcho, { oozBin: mockOoz });
        check('.usmap Oodle method 1 invokes ooz-decompress <input> <jobfile> contract', parsedOodle.compression === 1 && parsedOodle.structs.PalItemData?.Price === 'float', JSON.stringify(parsedOodle));
      }
    } finally {
      if (prevOozEnv !== undefined) process.env.PALSC_OOZ_BIN = prevOozEnv;
    }

    const hugeCvHdr = Buffer.alloc(24);
    hugeCvHdr.writeUInt16LE(0x30c4, 0);
    hugeCvHdr[2] = 4;
    hugeCvHdr.writeInt32LE(1, 3);
    hugeCvHdr.writeInt32LE(522, 7);
    hugeCvHdr.writeInt32LE(1009, 11);
    hugeCvHdr.writeUInt32LE(0xffffffff, 15);
    err = expectThrows(() => parseUsmapBuffer(hugeCvHdr), /truncated custom versions/i);
    check('.usmap rejects huge customVersionCount before allocating', err.ok, err.msg);

    const shortBodyComp = zlib.brotliCompressSync(Buffer.from([1, 0, 0, 0]));
    const shortBodyBuf = buildSyntheticUsmap({ compression: 2, compressedPayload: shortBodyComp, compressedSize: shortBodyComp.length, decompressedSize: 4 });
    err = expectThrows(() => parseUsmapBuffer(shortBodyBuf), /truncated/i);
    check('.usmap rejects truncated decompressed body cleanly', err.ok, err.msg);

    // CLI dry-run + --out + --json (offline against DEAD_API)
    const palsc = path.join(root, 'bin', 'palsc.mjs');
    const outDir = path.join(work, 'out-payload');
    let r = await run([
      palsc, 'snapshot-diff',
      '--from', hdrV1, '--to', hdrV2,
      '--from-buildid', '25246127', '--to-buildid', '25900111',
      '--from-version', '1.0.5', '--to-version', '1.1.0',
      '--table-map', tableMapPath,
      '--out', outDir, '--json',
    ]);
    check('CLI snapshot-diff --out --json exits 0 offline', r.code === 0, r.stderr);
    const cliJson = JSON.parse(r.stdout);
    check('CLI snapshot-diff --json outputs structured delta + files list', cliJson.pair === '1.0.5..1.1.0' && cliJson.hasChanges === true && cliJson.files.length === 3, r.stdout);
    check('CLI snapshot-diff --out writes atomic hub files + payload.json', existsSync(path.join(outDir, 'structs', '1.1.0.json')) && existsSync(path.join(outDir, 'diffs', '1.0.5..1.1.0.json')) && existsSync(path.join(outDir, 'diffs', '1.0.5..1.1.0.md')) && existsSync(path.join(outDir, 'payload.json')));

    // CLI snapshot-diff with versioned + Brotli .usmap (worked example)
    r = await run([
      palsc, 'snapshot-diff',
      '--from', usmap1Path, '--to', brotliPath,
      '--from-buildid', '25246127', '--to-buildid', '27405241',
      '--json',
    ]);
    const brotliCli = r.code === 0 ? JSON.parse(r.stdout) : null;
    check('CLI snapshot-diff decodes versioned + Brotli .usmap with buildids', r.code === 0 && brotliCli?.from?.buildid === '25246127' && brotliCli?.to?.buildid === '27405241' && brotliCli?.diff?.structs?.PalItemData?.retyped?.[0]?.to === 'float' && brotliCli?.diff?.enums?.EPalRarity?.added?.[0]?.name === 'Mythic', r.all);

    // CLI --ooz-bin forwarding on Oodle method 1 (without external binary, fails cleanly)
    const oodleCliPath = path.join(work, 'oodle.usmap');
    writeFileSync(oodleCliPath, buildSyntheticUsmap({ ...v2Schema, compression: 1, compressedPayload: Buffer.from('fake'), compressedSize: 4, decompressedSize: rawV2Payload.length }));
    r = await run([palsc, 'snapshot-diff', '--from', usmap1Path, '--to', oodleCliPath, '--ooz-bin', path.join(work, 'nope-ooz')], { PALSC_OOZ_BIN: '' });
    check('CLI snapshot-diff forwards --ooz-bin to parseUsmapBuffer', r.code === 1 && r.stderr.includes('nope-ooz'), r.all);

    // CLI validation guards before network
    r = await run([palsc, 'snapshot-diff', '--from', hdrV1]);
    check('CLI snapshot-diff missing --to exits 1', r.code === 1 && r.stderr.includes('requires both --from and --to'), r.all);

    const isolatedSnap = path.join(work, 'isolated');
    mkdirSync(isolatedSnap, { recursive: true });
    writeFileSync(path.join(isolatedSnap, 'a.json'), JSON.stringify({ palworldVersion: '1.0', structs: { S: { A: 'int32' } } }));
    writeFileSync(path.join(isolatedSnap, 'b.json'), JSON.stringify({ palworldVersion: '1.1', structs: { S: { A: 'int32', B: 'float' } } }));
    const isolatedSub = path.join(tmpdir(), `palsc-nobuild-${process.pid}`);
    mkdirSync(isolatedSub, { recursive: true });
    try {
      const fA = path.join(isolatedSub, 'a.json');
      const fB = path.join(isolatedSub, 'b.json');
      writeFileSync(fA, JSON.stringify({ palworldVersion: '1.0', structs: { S: { A: 'int32' } } }));
      writeFileSync(fB, JSON.stringify({ palworldVersion: '1.1', structs: { S: { A: 'int32', B: 'float' } } }));
      r = await run([palsc, 'snapshot-diff', '--from', fA, '--to', fB, '--submit']);
      check('CLI snapshot-diff --submit without Steam buildid fails before network', r.code === 1 && r.stderr.includes('pinned Steam buildid') && !r.all.includes('GitHub'), r.all);
    } finally {
      rmSync(isolatedSub, { recursive: true, force: true });
    }

    // Mock GitHub API: atomic single-commit PR submission (direct push + fork)
    let allowPush = true;
    const apiPosts = [];
    let blobSeq = 0;
    const snapServer = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        const { pathname } = new URL(req.url, 'http://x');
        const send = (code, obj) => {
          res.writeHead(code, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(obj));
        };
        if (req.method === 'POST') {
          const parsed = body ? JSON.parse(body) : null;
          apiPosts.push({ path: pathname, body: parsed });
          if (pathname.endsWith('/git/blobs')) return send(201, { sha: `blob${++blobSeq}`.padEnd(40, '0') });
          if (pathname.endsWith('/git/trees')) return send(201, { sha: 't'.repeat(40) });
          if (pathname.endsWith('/git/commits')) return send(201, { sha: 'c'.repeat(40) });
          if (pathname.endsWith('/git/refs')) return send(201, { ref: parsed.ref });
          if (pathname === '/repos/t/hub/forks') return send(202, { full_name: 'contrib/hub', owner: { login: 'contrib' } });
          if (pathname === '/repos/t/hub/pulls') return send(201, { html_url: 'https://example.test/pr/88', number: 88 });
          return send(201, {});
        }
        switch (pathname) {
          case '/repos/t/hub':
            return send(200, { default_branch: 'main', permissions: { push: allowPush, pull: true } });
          case '/user':
            return send(200, { login: 'contrib' });
          case '/repos/t/hub/pulls':
            return send(200, []);
          case '/repos/t/hub/git/ref/heads/main':
          case '/repos/contrib/hub/git/ref/heads/main':
            return send(200, { object: { sha: 'a'.repeat(40) } });
          case `/repos/t/hub/git/commits/${'a'.repeat(40)}`:
          case `/repos/contrib/hub/git/commits/${'a'.repeat(40)}`:
            return send(200, { tree: { sha: '0'.repeat(40) } });
          default:
            return send(404, { message: `mock: no route for ${req.method} ${pathname}` });
        }
      });
    });
    await new Promise((resolve) => snapServer.listen(0, '127.0.0.1', resolve));
    const snapBase = `http://127.0.0.1:${snapServer.address().port}`;
    const snapEnv = { PALSC_API_BASE: snapBase, GH_TOKEN: 'mock-token' };

    r = await run([
      palsc, 'snapshot-diff',
      '--from', usmap1Path, '--to', usmap2Path,
      '--from-buildid', '25246127', '--to-buildid', '25900111',
      '--from-version', '1.0.5', '--to-version', '1.1.0',
      '--repo', 't/hub', '--submit',
    ], snapEnv);
    check('mock snapshot-diff submit (push): exit 0 + PR URL', r.code === 0 && r.stdout.includes('PR created: https://example.test/pr/88'), r.all);
    const blobs = apiPosts.filter((p) => p.path === '/repos/t/hub/git/blobs');
    const trees = apiPosts.filter((p) => p.path === '/repos/t/hub/git/trees');
    const commits = apiPosts.filter((p) => p.path === '/repos/t/hub/git/commits');
    const snapPr = apiPosts.find((p) => p.path === '/repos/t/hub/pulls');
    check('mock snapshot-diff submit: atomic single commit with 3 blobs + 1 tree + 1 commit', blobs.length === 3 && trees.length === 1 && trees[0].body.tree.length === 3 && commits.length === 1, JSON.stringify({ blobs: blobs.length, trees: trees.length, commits: commits.length }));
    check('mock snapshot-diff submit: PR title & body cite Steam buildid with no em dashes', snapPr?.body.title.includes('25900111') && !snapPr?.body.body.includes('\u2014'), JSON.stringify(snapPr?.body));

    // Fork path
    allowPush = false;
    apiPosts.length = 0;
    r = await run([
      palsc, 'snapshot-diff',
      '--from', usmap1Path, '--to', usmap2Path,
      '--from-buildid', '25246127', '--to-buildid', '25900111',
      '--from-version', '1.0.5', '--to-version', '1.1.0',
      '--repo', 't/hub', '--submit',
    ], snapEnv);
    const forkPr = apiPosts.find((p) => p.path === '/repos/t/hub/pulls');
    check('mock snapshot-diff submit (fork): commits to fork and opens cross-repo PR', r.code === 0 && apiPosts.some((p) => p.path === '/repos/contrib/hub/git/commits') && forkPr?.body.head.startsWith('contrib:snapshot-diff-1.0.5..1.1.0-'), r.all);

    snapServer.close();
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
