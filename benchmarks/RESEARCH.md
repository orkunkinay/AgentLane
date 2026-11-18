# Competitor configuration review — 2026-11-18

Research source, release artifact and executed configuration are distinct. See
competitors.lock.json and immutable dependency locks. Latest releases were checked
at the beginning of this pass; the runner never resolves a moving latest version.
No external maintainer feedback or account communication was sent.

- [Playwright MCP](https://github.com/microsoft/playwright-mcp) npm 0.0.85 reports
  gitHead 4e0794dd0a0176519830a5ed27b491137cf9338f. Current repository HEAD at review
  was eb36463ee796ed71afd2c2cb1ec96d83770ed4df, so HEAD and release were not conflated.
  CLI and public tool schemas were inspected: explicit CDP, extension mode,
  background, shared contexts, screenshots, selectors and coordinate vision tools.
  Executed CDP/shared-context mode; extension's human pairing/default-profile path
  is not claimed tested. Short PWTEST_SOCKETS_DIR is a macOS socket-path fix, not a
  behavior/performance limitation imposed on the competitor.
- [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) npm
  1.13.0 reports gitHead b1e35e3ab1774664dfc66a2cb813a392535fe160. Reviewed HEAD was
  343e6b1e82a80221d1e17ed9d46b174da7563075. CLI/schema inspection verified pageId
  routing, background new_page and explicit WebSocket connections. Official
  telemetry/CrUX opt-outs avoid transmitting benchmark usage; required browser
  features were not disabled. AutoConnect requires browser approval/configuration;
  it is not silently replaced with the user's open Chrome.
- [Agent Lanes](https://github.com/ZipLyne-Agency/agent-lanes/tree/4b67532cc81555a72520eed646a140ce7f16c972)
  README, source file map and scripts/install.sh were inspected. The installer uses
  Library/LaunchAgents and a native virtual display, installs an Agent Safe Chrome
  launcher, registers a host and validates an occluded-window launch flag. This is
  an explicit NOT_TESTED blocker in a non-destructive disposable-profile suite,
  not an assertion that the product fails its focus/isolation contract.
- [Browser Use](https://github.com/browser-use/browser-use/tree/ccbdb8095fbaf903c748880a600054a34c7b6191)
  source version 1.0.6 uses Browser + Repl on browser-harness 0.1.13. These real
  layers were installed from hash-pinned Python distributions and inspected.
  Browser(cdp_url=...) is used; Browser('chrome') and profile copying are not.
  The model-free REPL path is internal and revision-sensitive, explicitly disclosed.
  Native capture_screenshot writes an artifact; printing base64 through model-cell
  output truncates at 12,000 characters. The correct file artifact route is used,
  without patching that model-output limit or replacing the browser backend.
- [Stagehand](https://github.com/browserbase/stagehand/tree/5a5b48acfadf637f2243233745fc5fc277b89b34)
  4.4.0 tag resolves via annotated tag 26be273273dd175c02a6402aa6dc4cfa51d4200a.
  Source/SDK docs and actual schemas were inspected. localBrowser.launch plus
  Stagehand.create is required before context/page operations; no model is needed
  for Page/Locator operations. A second native client registration was refused.
  Supported shared-connection Page concurrency is therefore labelled harness logical
  tasks, not multiple independent SDK clients. Viewport normalization uses its public
  setViewportSize API; no private control backend substitutes for the SDK.

Additional relevant candidates reviewed from primary repositories:
[Browser MCP](https://github.com/BrowserMCP/mcp) uses extension-connected existing
profiles and a relay; [LiveMCP](https://github.com/Magi-Labs/livemcp) supports a hub and
extension with documented session/tab lease limitations. They are sensible future
extension-pairing adapters, not installed or timed in this pass. Native Codex tooling
has no disposable-profile provider hook available here; existing native comparator
availability records remain historical, never replaced with Playwright timings.

Licenses reviewed: Apache-2.0 for Playwright MCP, Chrome DevTools MCP and Agent Lanes;
MIT for Browser Use/Browser Harness and Stagehand. Runtime source is not vendored;
locked dependencies keep their license files. No upstream code was copied.
