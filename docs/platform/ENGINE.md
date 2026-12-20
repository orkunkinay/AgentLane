# Isolated browser provisioning

Personal lanes use the user's installed Chrome. A production isolated session uses
a separately verified Chrome Headless Shell. The two paths never exchange profiles,
cookies or executables. The SDK accepts no browser path from a client.

From a reviewed source checkout with Node.js 22.13 or later and `/usr/bin/unzip`,
run the following commands. The container build runs the same preparation step.

```sh
npm ci --ignore-scripts
node scripts/prepare-isolated.mjs
node scripts/prepare-isolated.mjs --check
node deploy/worker/sandbox-smoke.mjs
```

The installer writes only to this checkout's ignored `artifacts/isolated`
directory. The online path requests the pinned public HTTPS archive without
redirects. An offline build can use `--archive /absolute/path/to/browser.zip`
on a fresh installation. The same size and SHA256 checks apply. The installer
verifies the entire archive before extraction, hashes every installed file by
relative name and content, rejects symlinks and requires an executable shell.
A failed check never silently replaces a prior installation. Inspect and
quarantine a damaged directory before provisioning a fresh copy.

The first isolated launch verifies the full tree once per worker process.
Concurrent launches share that check. The expected browser version is checked
on each launch before navigation. Keep the installation immutable for the
process lifetime. Protect the operator account, executable search path, source
and package installation. Anyone able to modify the running code or installed
libraries is inside this trust boundary. The Compose worker uses a read-only
root and a separate writable job volume. A digest verifies bytes against the
reviewed pin. It cannot establish the integrity of a compromised original vendor
or release operator.

## Current selection

The 19 December 2026 [stable channel manifest](https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json)
listed 159.0.8154.112. The [engine pins](../../src/platform/engine.js) record
download lengths, compressed SHA256 and sorted tree hashes for Linux arm64/x64
and macOS arm64/x64. All four archives were retrieved from the official
[Chrome for Testing distribution](https://github.com/GoogleChromeLabs/chrome-for-testing)
and checked against their object metadata. Actual sandboxed startup and
loopback collection passed on macOS arm64 and Linux arm64. Download verification
alone gives no runtime assurance on x64.

Playwright 1.65.1 bundles a different Chromium patch, 159.0.8154.6.
The [Playwright browser API](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-option-executable-path)
warns that alternate binaries can be incompatible. The isolated path explicitly
selects the verified stable patch and requires its own browser tests. The
extension and historical comparison fixtures retain the locked Playwright
browser for reproducibility. Use only disposable, synthetic environments for
those tests. They do not establish current browser security.

## Updating

1. Review [Chrome releases](https://chromereleases.googleblog.com/) and the
   public stable manifest. Review the [Node security releases](https://nodejs.org/en/blog/vulnerability/).
   An earlier scan does not cover future advisories.
2. Independently verify each vendor archive and record the byte count and
   SHA256. Review directory contents and license files. Each tree hash feeds
   the sorted relative file name, NUL, lowercase file SHA256 in hex and NUL
   to SHA256. The top-level vendor directory is omitted.
3. Review the changed pins and rebuild in a fresh directory. Recheck the
   complete tree and the sandbox. Run the [private gateway trial](DEPLOYMENT.md)
   before promoting an image. Retain prior evidence with the tested version.
4. Keep the worker image, gateway image, operator config and queue schema
   compatible. Never resume an uncertain effect by rerunning an old job.
