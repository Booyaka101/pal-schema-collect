# pal-schema-collect (`palsc`)

A dependency-free Node.js CLI that lets Palworld modders submit **[PalSchema](https://github.com/Okaetsu/PalSchema) Schema Generator** output to the **[palschema-hub](https://github.com/Booyaka101/palschema-hub)** registry as an automated GitHub PR.

PalSchema 0.6.0+ ships an in-game Schema Generator (UE4SS Debugging Tools → *Pal Schema* → *Generate JSON Schema Files*) that writes reflection-accurate `DT_*.schema.json` files — but only to the modder's local disk. The community has been asking for a shared, authoritative field reference since [PalSchema issue #53](https://github.com/Okaetsu/PalSchema/issues/53) (open since Aug 2025). `palsc` closes that loop: run it on your generator output and it validates, diffs against the registry, and opens the PR for you.

## How it works

```
palsc collect --dir <path> [--submit] [--repo owner/repo] [--token <gh-token>] [--path schemas/vX.Y]
palsc validate --dir <path>          # local-only validation, no network
palsc snapshot-diff --from <path> --to <path> [--from-buildid <id>] [--to-buildid <id>] [--out <dir>] [--json] [--submit]
```

1. **Scan + validate** `--dir` for `DT_*.schema.json`. Two formats are accepted:
   - **registry format** — `$schema`, `title` (must be `DT_*` and match the filename stem), `type: "object"`, `properties`;
   - **generator raw format** — what the Schema Generator actually writes (`{type, additionalProperties: {type, properties}}`, verified against PalSchema's `JsonSchemaGenerator.cpp`). Raw files are auto-converted to registry row format on submission, inlining relative `$ref`s to `enums.schema.json` / `utility.schema.json` when those files sit next to (or one level above) `--dir`.
   Any invalid file → **exit 1 with a specific error, before any network call**.
2. **Diff against the registry** via the GitHub contents API. The registry folder is auto-detected (latest `schemas/v*`, falling back to `schemas/`). Files are compared by git blob SHA, with a JSON deep-equal fallback so formatting-only differences don't count as changes. Result: `added` / `changed` / `unchanged`.
3. Nothing new → prints **`Registry already up to date`**, exit 0. Same if an identical submission is already pending in an open PR (no duplicate PRs).
4. Without `--submit` it stops after printing the diff (dry run). With `--submit` it creates a `schema-submission-<timestamp>` branch, commits each file via the contents API, and opens a PR titled `chore: add/update N schemas from Schema Generator`, printing the PR URL. If your token has push access to the registry the branch is created there directly; otherwise (the normal case for community submissions) `palsc` forks the registry to your account — reusing and syncing an existing fork — pushes the branch to the fork, and opens the PR from `you:branch`.
5. The same PR also updates the hub's catalog, `index.json` (new tables added, per-table metadata refreshed, `generatedAt` bumped), replicating the hub's `build-index.mjs` rules, so every submission is mergeable without follow-up work by the registry owner. `index.json` is the only catalog the hub's browser and `palschema-validate` read; the per-version `schemas/v<ver>/_manifest.json` is a paldex-derivation provenance snapshot nothing consumes, so submissions leave it untouched rather than mislabel Schema Generator tables as derived.

Token resolution: `--token` → `GH_TOKEN` → `GITHUB_TOKEN` → `gh auth token`. Read-only use (validate/diff/dry-run) needs no token. No credentials ship with the tool — `--submit` always acts as *your* GitHub account (classic PAT with `repo`/`public_repo` scope, or a `gh` login).

### Cross-build snapshot diffs (`palsc snapshot-diff`)

`palsc snapshot-diff` ingests two snapshots (UE4SS 4.0.0 C++ Header Dumps, uncompressed `.usmap` v1-v4 binaries, `palschema-hub` struct JSON files, or `DT_*.schema.json` folders), pins them to Steam `buildid` (via `--from-buildid` / `--to-buildid` or automatic `appmanifest_1623730.acf` lookup), computes structured struct, property, enum, and DataTable deltas (with conservative high/medium rename detection), and emits an atomic PR-ready payload for `palschema-hub`:

- `structs/<to>.json`
- `diffs/<from>..<to>.json`
- `diffs/<from>..<to>.md`

Run locally with `--out <dir>` and/or `--json` (zero network access), or pass `--submit` with a pinned `--to-buildid` to commit all payload files in one atomic Git Data API commit and open a PR against `palschema-hub`.

## The registry-side CI gate

`hub/` contains the files installed into palschema-hub (merged as [PR #1](https://github.com/Booyaka101/palschema-hub/pull/1)):

- `.github/workflows/validate-schema-pr.yml` — on every `pull_request` targeting `main`, runs the validator.
- `scripts/validate-schemas.js` — dependency-free; checks every `DT_*.schema.json` under `schemas/` (recursive) for the same rules `palsc` enforces locally. Exits non-zero on any failure.

`scripts/push-hub-ci.mjs` re-opens that CI PR against any fork (`node scripts/push-hub-ci.mjs owner/repo`).

### Keeping `items.json` fresh (hub-side, not the CLI)

The hub also publishes `items.json` — per-item **values** for `DT_ItemDataTable` (shown by `items.html`). This is item *data*, not schema, and comes from an external upstream (the paldex DataTable dump) via the hub's `scripts/build-items.mjs`. `palsc` cannot produce it: the CLI's inputs are Schema Generator *schema* files (field names/types), which carry no row values. So it is refreshed on a schedule instead:

- `hub/.github/workflows/refresh-items.yml` — weekly (+ manual `workflow_dispatch`) runs `build-items.mjs` and opens a PR **only when the item data actually changed** (the `generatedAt` timestamp alone doesn't count). Merging redeploys via the hub's `pages.yml`.
- `scripts/push-hub-items-refresh.mjs` installs that workflow into the hub (`node scripts/push-hub-items-refresh.mjs owner/repo`; merged as [PR #4](https://github.com/Booyaka101/palschema-hub/pull/4)). One-time repo setting: enable *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*.

## Run it

Published on npm as [`pal-schema-collect`](https://www.npmjs.com/package/pal-schema-collect) (npm rejected the short name `palsc` as too similar to `yalc`; the single-bin package means `npx pal-schema-collect` runs `palsc` directly):

```bash
npx pal-schema-collect validate --dir <your schemas folder>     # local-only, no network
npx pal-schema-collect collect  --dir <your schemas folder>     # dry run against the registry
npx pal-schema-collect collect  --dir <your schemas folder> --submit
```

Installed globally (`npm i -g pal-schema-collect`) the command is just `palsc`.

From a checkout:

```bash
npm test                                  # offline suite: 61 checks, no network (dead-port API + in-process mock GitHub API, incl. the fork flow)
node bin/palsc.mjs validate --dir test/fixtures/valid
node bin/palsc.mjs collect  --dir test-schemas            # live dry run against the registry
node bin/palsc.mjs collect  --dir test-schemas --submit   # opens the PR
```

Requirements: Node ≥ 18 (global `fetch`); `gh` CLI login (or a token) only for `--submit`. Verified on Node 22, Windows 11.

## Verified end-to-end (2026-07-24, real registry)

- `collect --dir test-schemas --submit` → created [palschema-hub PR #2](https://github.com/Booyaka101/palschema-hub/pull/2) with both schemas; the `validate-schema-pr` CI gate ran on it and **passed in 9s**. [PR #3](https://github.com/Booyaka101/palschema-hub/pull/3) additionally carried the catalog updates (`index.json` grew to 33 tables, verified on the branch); CI passed again. (Both closed after verification — the fixtures are synthetic tables.)
- Immediate re-run → `Registry already up to date` (pending-PR detection, no duplicate).
- Two real registry schemas copied locally + `--submit` → `Registry already up to date`, exit 0, nothing touched.
- Invalid schema (missing `properties`) + `--submit` → exit 1, names the file and rule, **before any GitHub call** (the test suite proves the no-network property by pointing the API base at an unroutable port).
- `npm pack` + `npx ./pal-schema-collect-0.1.0.tgz validate --dir test-schemas` → works (relative tarball path — npx on Windows silently no-ops on absolute ones).

## Best first distribution step

Post `palsc` in the [PalSchema issue #53](https://github.com/Okaetsu/PalSchema/issues/53) thread alongside the palschema-hub browser link: *"Generated schemas with the 0.6.x Schema Generator? `npx` this and your output becomes a registry PR."* That thread is precisely the audience that has generator output sitting on disk with nowhere to put it — and every submission upgrades the hub's derived schemas toward reflection-accurate authoritative ones.

## License

MIT
