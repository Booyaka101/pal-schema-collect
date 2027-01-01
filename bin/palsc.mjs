#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { collect, scanAndValidate, snapshotDiff } from '../src/collect.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const USAGE = `palsc ${pkg.version} — submit PalSchema Schema Generator output to palschema-hub

Usage:
  palsc collect --dir <path> [--submit] [--repo <owner/repo>] [--token <github-token>] [--path <schemas/vX.Y>]
  palsc validate --dir <path>
  palsc snapshot-diff --from <path> --to <path> [--from-buildid <id>] [--to-buildid <id>] [--ooz-bin <path>] [--out <dir>] [--json] [--submit]
  palsc --help | --version

Commands:
  collect        Validate DT_*.schema.json files in --dir, diff them against the
                 registry, and (with --submit) open a GitHub PR with new/changed ones.
  validate       Validate DT_*.schema.json files locally (no network).
  snapshot-diff  Ingest UE4SS 4.0.0 Header Dump, .usmap, or JSON snapshots pinned
                 to Steam buildid, compute struct/property/enum/DataTable deltas,
                 and emit an atomic PR-ready payload for palschema-hub.

Options:
  --dir <path>            Directory containing DT_*.schema.json files (e.g. the
                          Schema Generator's Mods/PalSchema/schemas/raw folder).
  --from <path>           Baseline snapshot (UE4SS header dump, .usmap, or JSON).
  --to <path>             Target snapshot (UE4SS header dump, .usmap, or JSON).
  --from-buildid <id>     Steam buildid for the baseline snapshot.
  --to-buildid <id>       Steam buildid for the target snapshot (required for --submit).
  --from-version <ver>    Palworld version label for the baseline snapshot.
  --to-version <ver>      Palworld version label for the target snapshot.
  --from-manifest <acf>   Steam appmanifest_1623730.acf for the baseline buildid.
  --to-manifest <acf>     Steam appmanifest_1623730.acf for the target buildid.
  --ue4ss-version <ver>   UE4SS version tag recorded in snapshots (default: 4.0.0).
  --table-map <file>      JSON mapping DT_* tables to row structs (or hub structs JSON).
  --ooz-bin <path>        Path to ooz-decompress binary for Oodle-compressed .usmap files
                          (falls back to PALSC_OOZ_BIN).
  --out <dir>             Write atomic palschema-hub payload files locally (no network).
  --json                  Print machine-readable JSON summary for snapshot-diff.
  --force                 Submit even when snapshot-diff finds zero schema changes.
  --submit                Actually open the PR. Without it, palsc stops after
                          printing the diff (dry run). Uses your GitHub account;
                          without push access to the registry, the branch is
                          pushed to an automatic fork and the PR opened from it.
  --repo <owner/repo>     Target registry repo (default: Booyaka101/palschema-hub).
  --token <token>         GitHub token. Falls back to GH_TOKEN, GITHUB_TOKEN, then
                          \`gh auth token\`.
  --path <path>           Registry folder inside the repo. Default: auto-detect the
                          latest schemas/v* folder (falls back to schemas/).

Accepted file formats: palschema-hub registry schemas ($schema/title/type/properties)
and PalSchema Schema Generator raw output (auto-converted on submission).`;

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--dir':
      case '--repo':
      case '--token':
      case '--path':
      case '--from':
      case '--to':
      case '--from-buildid':
      case '--to-buildid':
      case '--from-version':
      case '--to-version':
      case '--from-manifest':
      case '--to-manifest':
      case '--ue4ss-version':
      case '--table-map':
      case '--ooz-bin':
      case '--out': {
        const v = argv[++i];
        if (v === undefined || v.startsWith('--')) throw new Error(`${a} requires a value`);
        const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        opts[key] = v;
        break;
      }
      case '--submit':
        opts.submit = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      case '--version':
      case '-V':
        opts.version = true;
        break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
        opts._.push(a);
    }
  }
  return opts;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`error: ${e.message}`);
    console.error(USAGE);
    return 1;
  }
  if (opts.version) {
    console.log(pkg.version);
    return 0;
  }
  const command = opts._[0];
  if (opts.help || !command) {
    console.log(USAGE);
    return opts.help ? 0 : 1;
  }
  if (command === 'snapshot-diff') {
    if (!opts.from || !opts.to) {
      console.error('error: snapshot-diff requires both --from and --to');
      return 1;
    }
    return snapshotDiff({
      from: opts.from,
      to: opts.to,
      fromBuildid: opts.fromBuildid,
      toBuildid: opts.toBuildid,
      fromVersion: opts.fromVersion,
      toVersion: opts.toVersion,
      fromManifest: opts.fromManifest,
      toManifest: opts.toManifest,
      ue4ssVersion: opts.ue4ssVersion || '4.0.0',
      tableMap: opts.tableMap,
      oozBin: opts.oozBin,
      out: opts.out,
      json: !!opts.json,
      force: !!opts.force,
      submit: !!opts.submit,
      repo: opts.repo || 'Booyaka101/palschema-hub',
      token: opts.token,
    });
  }
  if (!opts.dir) {
    console.error('error: --dir is required');
    return 1;
  }
  if (command === 'validate') {
    const res = scanAndValidate(opts.dir, { palscVersion: pkg.version });
    if (res.errorCount) {
      console.error(`\n${res.errorCount} validation error(s).`);
      return 1;
    }
    for (const e of res.entries) console.log(`  ok ${e.filename} (${e.format === 'raw' ? 'generator raw format' : 'registry format'})`);
    console.log(`${res.entries.length} schema file(s) valid.`);
    return 0;
  }
  if (command === 'collect') {
    return collect({
      dir: opts.dir,
      submit: !!opts.submit,
      repo: opts.repo || 'Booyaka101/palschema-hub',
      token: opts.token,
      path: opts.path,
      palscVersion: pkg.version,
    });
  }
  console.error(`error: unknown command "${command}"`);
  console.error(USAGE);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  }
);
