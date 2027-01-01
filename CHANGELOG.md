# Changelog

## 0.4.0 - 2027-01-01

- Added versioned and compressed Unreal `.usmap` v1-v4 decoding to `parseUsmapBuffer()` (`src/snapshot.mjs`), supporting `bHasVersioning` headers (`FileVersionUE4`, `FileVersionUE5`, custom version GUID/version pairs, `NetCL`), native Brotli (method 2), native Zstd (method 3 via `zlib.zstdDecompressSync` on Node 22.15+/23.8+/24+, with an actionable error on older Node), and optional Oodle (method 1 via `--ooz-bin <path>` or `PALSC_OOZ_BIN` using the `ooz-decompress <input> <jobfile>` contract without a shell).
- Added strict bounds and decompressed byte-length validation in `parseUsmapBuffer()` and forwarded `--ooz-bin` through `bin/palsc.mjs` and `src/collect.mjs`.
- Fixed `src/indexes.mjs` for `palschema-hub` CI parity: exported numeric dotted-version comparator `cmpVersions` (reused in `src/collect.mjs`) so `root.versions` sorts `1.2` before `1.10`, and preserved existing table `.note` metadata across updates and newly submitted versions (preventing `check-index.mjs` failures on noted tables such as `DT_ItemLotteryDataTable`).
- Updated `README.md` to document `--ooz-bin`, compressed/versioned `.usmap` support, the current offline test count, and `palschema-hub`'s current daily currency-watch `refresh-items.yml` workflow.
- Added 21 offline tests in `test/run-tests.mjs` on Windows/Node 22 (plus 1 POSIX mock `ooz-decompress` test on Linux/macOS) covering numeric version ordering, `.note` preservation and cloning, versioned/compressed `.usmap` decoding, and boundary/error handling.

## 0.3.1 - 2026-12-21

- Published via npm OIDC Trusted Publishing with verified SLSA provenance from GitHub Actions (`release.yml`).

## 0.3.0 - 2026-12-20

- Added `palsc snapshot-diff` (`src/snapshot.mjs`, `src/collect.mjs`, `bin/palsc.mjs`) to ingest UE4SS 4.0.0 C++ Header Dumps, uncompressed `.usmap` v1-v4 binaries, `palschema-hub` struct JSON snapshots, and `DT_*.schema.json` directories pinned to Steam `buildid` (via `--from-buildid`/`--to-buildid` or automatic `appmanifest_1623730.acf` lookup).
- Computed structured struct, property (including conservative high/medium rename detection), enum, and DataTable deltas and emitted atomic `palschema-hub`-compatible PR payloads (`structs/<to>.json`, `diffs/<from>..<to>.json`, `diffs/<from>..<to>.md`) in dry-run, `--json`, `--out <dir>`, and `--submit` (single atomic Git Data API commit with automatic fork fallback) modes.
- Added 22 offline unit, CLI, and mock GitHub API tests covering header dump parsing, synthetic `.usmap` v4 decoding, Steam buildid pinning, local payload output, and atomic PR creation.

## 0.2.1 - 2026-08-01

- Published releases via npm OIDC trusted publishing with provenance.
- Supported PalSchema Schema Generator raw format conversion, automatic fork submission, and `index.json` catalog updates.
