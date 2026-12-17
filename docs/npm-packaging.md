# npm Packaging

Buildmarks is published to npm as a library and CLI. For a profile README that only needs generated artifacts, `0disoft/buildmarks@v0` remains the supported path.

## Current Status

- npm package name: `buildmarks`
- Current package version: `1.13.0`
- CLI entry point: `dist/cli/buildmarks.js` (installed as `buildmarks`).
- Export the library from `dist/index.js` with TypeScript declarations at `dist/index.d.ts`.
- Keep the package contents dry-run checkable with `npm pack --dry-run`.
- Ship the static report schema at `schemas/buildmarks-report-v2.schema.json`.
- Keep `0disoft/buildmarks@v0` as the recommended profile README artifact workflow.
- Publish from `.github/workflows/release.yml` with npm Trusted Publisher OIDC when the pushed `vX.Y.Z` tag matches `package.json`.

## Trusted Publisher Settings

Configure the npm package Trusted Publisher connection with:

- Publisher: GitHub Actions
- Organization or user: `0disoft`
- Repository: `buildmarks`
- Workflow filename: `release.yml`
- Environment name: `npm`
- Allowed actions: `npm publish`

## CLI

Use `npx buildmarks@1.13.0 evaluate --demo` or `bunx buildmarks@1.13.0 evaluate --demo` with Node.js 22+ installed. See [CLI reference](cli.md). Existing Bun scripts and Action inputs retain their original arguments. The package includes the example fixture used by the CLI.

## Package Contents Dry Run

Run:

```bash
npm pack --dry-run
```

The package should include the public OSS core, build output, declarations, examples, and the machine-readable report contract:

- `dist/`
- `src/`
- `docs/`
- `examples/`
- `fixtures/`
- `schemas/`
- `action.yml`
- `CHANGELOG.md`
- `README.md`
- `LICENSE`

Generated `dist/` is created during `prepack`; it belongs in the package but not in the repository. Generated `out/` demo artifacts are intentionally excluded.

## JSON and Scoring Versions

Static JSON reports currently declare `schemaVersion: "buildmarks-report/v2"`. Consumers can validate that envelope with the packaged file `schemas/buildmarks-report-v2.schema.json`.

The same report also carries `methodologyVersion: "3.0.0"`. `schemaVersion` names the JSON shape, while `methodologyVersion` names the scoring rules that produced the values. Consumers should not treat one as an alias for the other.
