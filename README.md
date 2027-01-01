<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.svg">
  <img alt="pal-schema-collect: Validates PalSchema Schema Generator output and submits it to palschema-hub as an automated GitHub PR." src=".github/assets/banner-dark.svg" width="100%">
</picture>

<p align="center">
  <a href="https://www.npmjs.com/package/pal-schema-collect"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-1-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-1-light.svg">
    <img alt="Install on npm" src=".github/assets/btn-1-dark.svg" height="34">
  </picture></a>&nbsp;
  <a href="https://github.com/Booyaka101/pal-schema-collect/releases/tag/v0.4.0"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-2-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-2-light.svg">
    <img alt="Release v0.4.0" src=".github/assets/btn-2-dark.svg" height="34">
  </picture></a>&nbsp;
  <a href="https://github.com/Booyaka101/palschema-hub"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-3-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-3-light.svg">
    <img alt="palschema-hub" src=".github/assets/btn-3-dark.svg" height="34">
  </picture></a>
</p>

<p align="center">
  <a href="https://github.com/Booyaka101/pal-schema-collect/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Booyaka101/pal-schema-collect/ci.yml?branch=main&style=flat-square&label=CI&labelColor=181816&color=1f6f4a"></a>
  <a href="https://github.com/Booyaka101/pal-schema-collect/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/Booyaka101/pal-schema-collect?style=flat-square&label=release&labelColor=181816&color=c24d2c"></a>
  <a href="https://www.npmjs.com/package/pal-schema-collect"><img alt="npm" src="https://img.shields.io/npm/v/pal-schema-collect?style=flat-square&label=npm&labelColor=181816&color=c24d2c"></a>
  <img alt="Node" src="https://img.shields.io/badge/node-%3E%3D18-5c5a54?style=flat-square&labelColor=181816">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-5c5a54?style=flat-square&labelColor=181816"></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a>&nbsp;&middot;&nbsp;<a href="#pipeline">Pipeline</a>&nbsp;&middot;&nbsp;<a href="#raw-to-registry-conversion">Conversion</a>&nbsp;&middot;&nbsp;<a href="#telemetry">Telemetry</a>&nbsp;&middot;&nbsp;<a href="#reference">Reference</a>
</p>

A dependency-free Node.js CLI (`palsc`) that lets Palworld modders submit **[PalSchema](https://github.com/Okaetsu/PalSchema) Schema Generator** output to the **[palschema-hub](https://github.com/Booyaka101/palschema-hub)** registry as an automated GitHub PR.

PalSchema 0.6.0+ ships an in-game Schema Generator (UE4SS Debugging Tools -> *Pal Schema* -> *Generate JSON Schema Files*) that writes reflection-accurate `DT_*.schema.json` files, but only to local disk. The community has been asking for a shared, authoritative field reference since [PalSchema issue #53](https://github.com/Okaetsu/PalSchema/issues/53) (open since Aug 2025). `palsc` closes that loop: run it on your generator output and it validates, diffs against the registry, and opens the PR for you.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/demo-light.svg">
  <img alt="pal-schema-collect terminal replay" src=".github/assets/demo-dark.svg" width="100%">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Quick Start

Published on npm as [`pal-schema-collect`](https://www.npmjs.com/package/pal-schema-collect) (npm rejected the short name `palsc` as too similar to `yalc`; the single-bin package means `npx pal-schema-collect` runs `palsc` directly):

```bash
npx pal-schema-collect validate --dir <your schemas folder>     # local-only, no network
npx pal-schema-collect collect  --dir <your schemas folder>     # dry run against the registry
npx pal-schema-collect collect  --dir <your schemas folder> --submit
```

Installed globally (`npm i -g pal-schema-collect`), the command is `palsc`.

```bash
palsc collect --dir <path> [--submit] [--repo owner/repo] [--token <gh-token>] [--path schemas/vX.Y]
palsc validate --dir <path>
palsc snapshot-diff --from <path> --to <path> [--from-buildid <id>] [--to-buildid <id>] [--ooz-bin <path>] [--out <dir>] [--json] [--submit]
```

From a checkout:

```bash
npm test                                  # offline suite: 104 checks on Win/Node 22, no network (dead-port API + mock GitHub API, incl. fork flow)
node bin/palsc.mjs validate --dir test/fixtures/valid
node bin/palsc.mjs collect  --dir test-schemas            # live dry run against the registry
node bin/palsc.mjs collect  --dir test-schemas --submit   # opens the PR
```

Requirements: Node >= 18 (global `fetch`); `gh` CLI login (or a token) only for `--submit`. Verified on Node 22, Windows 11.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Pipeline

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pipeline-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/pipeline-light.svg">
  <img alt="pal-schema-collect architecture pipeline" src=".github/assets/pipeline-dark.svg" width="100%">
</picture>

1. **Scan and validate** `--dir` for `DT_*.schema.json`. Two formats are accepted:
   - **registry format**: `$schema`, `title` (must be `DT_*` and match the filename stem), `type: "object"`, `properties`.
   - **generator raw format**: what the Schema Generator actually writes (`{type, additionalProperties: {type, properties}}`, verified against PalSchema's `JsonSchemaGenerator.cpp`). Raw files are auto-converted to registry row format on submission, inlining relative `$ref`s to `enums.schema.json` and `utility.schema.json` when those files sit next to (or one level above) `--dir`.
   Any invalid file exits `1` with a specific error, before any network call.
2. **Diff against the registry** via the GitHub contents API. The registry folder is auto-detected (latest `schemas/v*`, falling back to `schemas/`). Files are compared by git blob SHA, with a JSON deep-equal fallback so formatting-only differences do not count as changes. Result: `added` / `changed` / `unchanged`.
3. **Deduplicate**: nothing new prints **`Registry already up to date`** and exits `0`. Same if an identical submission is already pending in an open PR (no duplicate PRs).
4. **Dry run or submit**: without `--submit`, `palsc` stops after printing the diff. With `--submit`, it creates a `schema-submission-<timestamp>` branch, commits each file via the contents API, and opens a PR titled `chore: add/update N schemas from Schema Generator`, printing the PR URL. If your token has push access to the registry the branch is created there directly; otherwise (the normal case for community submissions) `palsc` forks the registry to your account (reusing and syncing an existing fork), pushes the branch to the fork, and opens the PR from `you:branch`.
5. **Sync catalog**: the same PR also updates the hub's catalog, `index.json` (new tables added, per-table metadata refreshed, `generatedAt` bumped), replicating the hub's `build-index.mjs` rules so every submission is mergeable without follow-up work by the registry owner. `index.json` is the only catalog the hub's browser and `palschema-validate` read; the per-version `schemas/v<ver>/_manifest.json` is a paldex-derivation provenance snapshot nothing consumes, so submissions leave it untouched rather than mislabel Schema Generator tables as derived.

Token resolution: `--token` -> `GH_TOKEN` -> `GITHUB_TOKEN` -> `gh auth token`. Read-only use (`validate`/diff/dry-run) needs no token. No credentials ship with the tool; `--submit` always acts as *your* GitHub account (classic PAT with `repo`/`public_repo` scope, or a `gh` login).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Raw-to-Registry Conversion

When `palsc` reads a generator raw file like `test/fixtures/generator-output/raw/DT_RawFixture.schema.json`, `convertRawToRegistry()` hoists row properties, injects registry metadata, inlines adjacent enum/utility `$ref`s, and allows `$Filters`:

```diff
+ "$schema": "http://json-schema.org/draft-07/schema#",
+ "title": "DT_RawFixture",
+ "$comment": "palschema-hub | table=DT_RawFixture | source=palschema-schema-generator | converted-by=palsc v0.4.0",
  "type": "object",
- "additionalProperties": { "type": "object", "properties": {
+ "properties": {
    "Gender": {
-     "$ref": "../enums.schema.json#/definitions/EPalGenderType"
+     "type": "string",
+     "enum": ["EPalGenderType::None", "EPalGenderType::Male", "EPalGenderType::Female"]
    },
+   "$Filters": { "description": "PalSchema row-filter metadata ..." }
  },
+ "additionalProperties": false
```

### Cross-build snapshot diffs (`palsc snapshot-diff`)

`palsc snapshot-diff` ingests two snapshots (UE4SS 4.0.0 C++ Header Dumps, uncompressed, compressed [Brotli, Zstd on Node 22.15+/23.8+/24+, or Oodle via `--ooz-bin` / `PALSC_OOZ_BIN`], and versioned `.usmap` v1-v4 binaries, `palschema-hub` struct JSON files, or `DT_*.schema.json` folders), pins them to Steam `buildid` (via `--from-buildid` / `--to-buildid` or automatic `appmanifest_1623730.acf` lookup), computes structured struct, property, enum, and DataTable deltas (with conservative high/medium rename detection), and emits an atomic PR-ready payload for `palschema-hub`:

- `structs/<to>.json`
- `diffs/<from>..<to>.json`
- `diffs/<from>..<to>.md`

Run locally with `--out <dir>` and/or `--json` (zero network access), or pass `--submit` with a pinned `--to-buildid` to commit all payload files in one atomic Git Data API commit and open a PR against `palschema-hub`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Telemetry

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/metrics-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/metrics-light.svg">
  <img alt="pal-schema-collect measured telemetry" src=".github/assets/metrics-dark.svg" width="100%">
</picture>

Measured offline via `npm test` (`104 passed, 0 failed` on Windows / Node 22, `105` on POSIX with the mock `ooz-decompress` executable, zero runtime dependencies): validation/convert/index unit tests (34), `snapshot-diff` header/`.usmap`/PR tests (37 on Windows / Node 22), mock GitHub API submit/fork flows (20), CLI exit-code checks (10), and hub validator tests (3).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg">
  <img alt="" src=".github/assets/divider-dark.svg" width="100%">
</picture>

## Reference

<details><summary><strong>CLI flags and options</strong></summary>

| Option | Purpose |
| --- | --- |
| `--dir <path>` | Directory containing `DT_*.schema.json` files (e.g. `Mods/PalSchema/schemas/raw`). |
| `--from <path>` | Baseline snapshot (UE4SS header dump, `.usmap`, or JSON). |
| `--to <path>` | Target snapshot (UE4SS header dump, `.usmap`, or JSON). |
| `--from-buildid <id>` | Steam `buildid` for the baseline snapshot. |
| `--to-buildid <id>` | Steam `buildid` for the target snapshot (required for `--submit`). |
| `--from-version <ver>` | Palworld version label for the baseline snapshot. |
| `--to-version <ver>` | Palworld version label for the target snapshot. |
| `--from-manifest <acf>` | Steam `appmanifest_1623730.acf` for the baseline `buildid`. |
| `--to-manifest <acf>` | Steam `appmanifest_1623730.acf` for the target `buildid`. |
| `--ue4ss-version <ver>` | UE4SS version tag recorded in snapshots (default: `4.0.0`). |
| `--table-map <file>` | JSON mapping `DT_*` tables to row structs (or hub structs JSON). |
| `--ooz-bin <path>` | Path to `ooz-decompress` binary for Oodle-compressed `.usmap` files (falls back to `PALSC_OOZ_BIN`). |
| `--out <dir>` | Write atomic `palschema-hub` payload files locally (no network). |
| `--json` | Print machine-readable JSON summary for `snapshot-diff`. |
| `--force` | Submit even when `snapshot-diff` finds zero schema changes. |
| `--submit` | Actually open the PR. Without it, `palsc` stops after printing the diff (dry run). Auto-forks if your account lacks push access. |
| `--repo <owner/repo>` | Target registry repo (default: `Booyaka101/palschema-hub`). |
| `--token <token>` | GitHub token. Falls back to `GH_TOKEN`, `GITHUB_TOKEN`, then `gh auth token`. |
| `--path <path>` | Registry folder inside the repo. Default: auto-detect latest `schemas/v*` folder (falls back to `schemas/`). |
| `--help`, `-h` | Show usage help. |
| `--version`, `-V` | Print package version (`0.4.0`). |

</details>

<details><summary><strong>Registry-side CI gate and scheduled items.json refresh</strong></summary>

`hub/` contains the files installed into `palschema-hub` (merged as [PR #1](https://github.com/Booyaka101/palschema-hub/pull/1)):

- `.github/workflows/validate-schema-pr.yml`: on every `pull_request` targeting `main`, runs the validator.
- `scripts/validate-schemas.js`: dependency-free; checks every `DT_*.schema.json` under `schemas/` (recursive) for the same rules `palsc` enforces locally. Exits non-zero on any failure.

`scripts/push-hub-ci.mjs` re-opens that CI PR against any fork (`node scripts/push-hub-ci.mjs owner/repo`).

### Keeping `items.json` and registry versions watched (hub-side, not the CLI)

The hub also publishes `items.json`, per-item **values** for `DT_ItemDataTable` (shown by `items.html`). This is item *data*, not schema, so `palsc` cannot produce it from Schema Generator field definitions. `palschema-hub`'s live `.github/workflows/refresh-items.yml` replaced the original weekly `build-items.mjs` refresh (the upstream `blaynem/paldex` dump froze at Jan 2024) with a daily (`06:00 UTC` + `workflow_dispatch`) currency watch that:

- compares the upstream `blaynem/paldex` `DT_ItemDataTable.json` commit SHA against `items.json._provenance.sourceCommit` and opens an issue only if it changed or returned 404;
- runs `scripts/check-currency.mjs` against the live Steam news API and `localcc/PalworldModdingKit` commits.

The copy under `hub/.github/workflows/refresh-items.yml` and `scripts/push-hub-items-refresh.mjs` remain here only as the original template installed in [palschema-hub PR #4](https://github.com/Booyaka101/palschema-hub/pull/4).

</details>

<details><summary><strong>Verified end-to-end (2026-07-24, real registry) and distribution note</strong></summary>

- `collect --dir test-schemas --submit` created [palschema-hub PR #2](https://github.com/Booyaka101/palschema-hub/pull/2) with both schemas; the `validate-schema-pr` CI gate ran on it and **passed in 9s**. [PR #3](https://github.com/Booyaka101/palschema-hub/pull/3) additionally carried the catalog updates (`index.json` grew to 33 tables, verified on the branch); CI passed again. (Both closed after verification; the fixtures are synthetic tables.)
- Immediate re-run printed `Registry already up to date` (pending-PR detection, no duplicate).
- Two real registry schemas copied locally + `--submit` printed `Registry already up to date`, exited `0`, and touched nothing.
- Invalid schema (missing `properties`) + `--submit` exited `1`, naming the file and rule, **before any GitHub call** (the test suite proves the no-network property by pointing the API base at an unroutable port).
- `npm pack` + `npx ./pal-schema-collect-0.1.0.tgz validate --dir test-schemas` worked (relative tarball path; `npx` on Windows silently no-ops on absolute ones).

### Best first distribution step

Post `palsc` in the [PalSchema issue #53](https://github.com/Okaetsu/PalSchema/issues/53) thread alongside the `palschema-hub` browser link: *"Generated schemas with the 0.6.x Schema Generator? `npx` this and your output becomes a registry PR."* That thread is precisely the audience that has generator output sitting on disk with nowhere to put it, and every submission upgrades the hub's derived schemas toward reflection-accurate authoritative ones.

</details>

## License

MIT
