# Release verification

Run `node scripts/release-check.mjs` to verify exact direct dependency versions,
registry artifact integrity, synchronized package and extension versions, and common
credential markers in runtime source. The generated `artifacts/release/dependencies.json`
records dependency versions, licenses, integrity values and lockfile digest. This is
an inventory with its own declared format. It is not a CycloneDX or SPDX SBOM.
Credential pattern scanning cannot detect every secret. Review release contents too.

`npm run check` recursively checks JavaScript syntax in runtime, extension, scripts,
experiments and tests. `npm run package:extension` validates permission grants and
synchronized lock versions, then verifies exact ZIP members. ZIP timestamps use UTC
and fixed file dates. Set `AGENTLANE_PACKAGE_OUTPUT` to a disposable output directory
when comparing builds. Do not replace the historical submitted archive.

CI pins checkout and setup-node v4 to revisions resolved from their upstream Git
repositories on 2026-12-19. It uses read-only repository permissions, installs from
the lock without lifecycle scripts, audits dependencies and runs release, type,
platform, existing policy and disposable browser checks. Workflow configuration is
not evidence of a successful GitHub-hosted run. Publication remains a separate
operator decision after evidence review.
