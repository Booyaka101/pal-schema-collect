# Changelog

## 0.3.1 - 2026-12-21

- Published via npm OIDC Trusted Publishing with verified SLSA provenance from GitHub Actions (`release.yml`).

## 0.3.0 - 2026-12-20

- Added `palsc snapshot-diff` (`src/snapshot.mjs`, `src/collect.mjs`, `bin/palsc.mjs`) to ingest UE4SS 4.0.0 C++ Header Dumps, uncompressed `.usmap` v1-v4 binaries, `palschema-hub` struct JSON snapshots, and `DT_*.schema.json` directories pinned to Steam `buildid` (via `--from-buildid`/`--to-buildid` or automatic `appmanifest_1623730.acf` lookup).
- Computed structured struct, property (including conservative high/medium rename detection), enum, and DataTable deltas and emitted atomic `palschema-hub`-compatible PR payloads (`structs/<to>.json`, `diffs/<from>..<to>.json`, `diffs/<from>..<to>.md`) in dry-run, `--json`, `--out <dir>`, and `--submit` (single atomic Git Data API commit with automatic fork fallback) modes.
- Added 22 offline unit, CLI, and mock GitHub API tests covering header dump parsing, synthetic `.usmap` v4 decoding, Steam buildid pinning, local payload output, and atomic PR creation.

## 0.2.1 - 2026-08-01

- Published releases via npm OIDC trusted publishing with provenance.
- Supported PalSchema Schema Generator raw format conversion, automatic fork submission, and `index.json` catalog updates.
