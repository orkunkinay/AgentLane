# Chrome Web Store beta submission

## Current installation

[Install the existing store item](https://chromewebstore.google.com/detail/agentlane/mpiigaljakpfmmihkahppdaaccmpgmmk)
and follow [the setup guide](../STORE-SETUP.md). Public listing version 0.1.1 and a
working store-installed bridge were verified on 2026-11-18. The developer dashboard
has not been re-inspected here; the record below preserves the submission-time state.
Future releases update this existing item with a new version, not a new store item.

## Historical submission record (2026-11-17)

Version 0.1.1 was submitted on 17 November 2026. Google confirmed submission and
reported **Pending review** for item `mpiigaljakpfmmihkahppdaaccmpgmmk`.
Distribution is **Unlisted**, with automatic publication enabled after approval.
That record predates the live-listing verification above. The icon, three screenshots,
small promo tile, privacy declarations, policy URL and reviewer setup were saved.
See [submission-status.json](submission-status.json) for the package hash and status.


Target: AgentLane 0.1.1, English, unlisted beta, Developer Tools category.
The listing must disclose macOS, Chrome 134+, Node.js 22+, the separately installed
native messaging host/MCP server, and an MCP-compatible client. AI provider costs
and data policies depend on the user's chosen client/provider.

## Current 0.2.0 source preparation

The 0.2.0 build is not submitted or published. Its extension-only ZIP contains a script-defined
allowlist, including packaged semantic and scope enforcement; the historical 0.1.1 submission had 15.
Review the updated metadata disclosure (acceptance version 4, plus separate SDK version 4), local SQLite journal,
Node 22.13+ requirement and human/policy controls before a future submission. Do not
replace the old submission hash with a newly built archive hash.

## Prepared materials

- `npm run package:extension`: extension-only ZIP, SHA-256 and build-info.json in
  `artifacts/chrome-store/`. The current script verifies the exact allowlist recorded in build-info.json.
- `npm run assets:store`: three opaque 1280x800 screenshots, 440x280 promo tile and
  128px icon. Screenshots show disposable-profile UI and synthetic data, with setup
  prerequisites and experimental limitations visible in the artwork.
- `description.txt`: store description, including setup and privacy disclosures.
- `listing.json`: summary, URLs, single purpose and permission explanations.
- `reviewer-instructions.md`: reproducible local bridge/MCP installation and synthetic
  workflow with no real-account credentials or paid model calls required.
- Public privacy page: https://orkunkinay.github.io/AgentLane/privacy/
- The first-run checkbox is required before native bridge connection and acceptance
  is stored locally as accessConsentVersion=4. Optional SDK access stores
  semanticConsentVersion=4 separately. Confirm that versions 1 through 3 leave
  SDK access off without invalidating a current visual decision.
- Run the [receipt race](../platform/REVIEW-RECEIPTS.md#shared-chrome-reservations)
  with the candidate ZIP. Verify local fingerprint retention and deletion alongside
  the operation using `node --test test/broker-store.test.js`.

## Earlier validation record

These results describe an earlier preparation pass. They do not qualify the current
0.2.0 candidate. Consult the current implementation inventory and exact build evidence.

- 37 unit/transport/migration/installer tests passed.
- Setup integration passed first-run disclosure enforcement and persistence,
  saved-site preservation, repeated lane creation and native-host restart with the
  same MCP process. It also passed against the extracted upload ZIP.
- Headless MCP/native/Chrome navigation-probe integration passed 30 rounds, preserving
  human fixture input/selected tab, iframe/history capture and selected/any URL policy.
- Native-select integration passed mouse/keyboard, dynamic controls, open shadow roots,
  cross-origin iframe, navigation/CSP and conflicting-style refusal checks.
- Site link/tool validation and source formatting passed. Mobile/desktop privacy and
  all store artwork were rendered and visually inspected.
- Repeated packaging produced the same archive hash. The ZIP contains no native host,
  node_modules, environment files, source checkout, test data or personal screenshots.
- This release does not claim a new full live mail journey, cross-platform verification,
  universal native-dialog/closed-shadow isolation, or a new clean physical-desktop run.

## Historical first-submission procedure (completed for 0.1.1)

1. Complete developer registration if required. Acceptance of Google's binding
   agreement needs action-time confirmation; payment requires an explicit fee limit.
2. Upload `agentlane-0.1.1.zip` as a new item and record its assigned extension ID.
3. Fill English store copy, category, official website, support and privacy URLs.
4. Upload store icon, screenshots and optional promo tile.
5. Enter single purpose and all three permission justifications. No remotely hosted
   extension logic is used; the fixed select bootstrap is bundled in the ZIP.
6. Declare screenshot/URL/input processing accurately. Website content, user activity,
   requested browsing URLs and sensitive information visible in those pixels/text are
   handled by the MCP pipeline. Do not claim no data handling just because the project
   operates no collection server. Reflect applicable dashboard categories, including
   personal communications, personal/authentication, financial, health or location
   data when present in user-directed pages. Certify limited use only consistently
   with the privacy page, source behavior and downstream client/provider explanation.
7. Choose Unlisted distribution. It is link-accessible, not private, and still undergoes
   the ordinary review requirements. Do not promise public-store discoverability.
8. Provide reviewer instructions and submit for review. Record the actual dashboard
   status and item URL; upload/draft creation alone is not a successful submission.
9. Update install links and native-host instructions with the real store extension ID.
   Existing unpacked IDs must not silently gain broadened native-host origins.

Policy references checked on 17 November 2026:

- https://developer.chrome.com/docs/webstore/cws-dashboard-distribution
- https://developer.chrome.com/docs/webstore/cws-dashboard-listing
- https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- https://developer.chrome.com/docs/webstore/program-policies/policies
- https://developer.chrome.com/docs/webstore/images

This checklist preserves first-submission evidence. Verify the developer dashboard
before claiming a current review/approval status or the outcome of a future release.

### Guarded 0.2.0 source follow-up

The current local ZIP has 23 allowlisted files, including the packaged semantic
reader and scoped authorization module. It requests declarativeNetRequest and HTTP(S) host permissions;
review source listing/privacy/setup and permission prompts before any submission.
The historical 0.1.1 submitted archive/hash is unchanged. Browser enforcement,
worker continuity and physical acceptance matrices are in the main docs.

## Candidate copy and privacy gate

Check the current [dashboard listing instructions](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
and [privacy practice requirements](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy).
Review each permission and host pattern in `listing.json` against the
manifest. Confirm compatible versions of the native helper and client
are available separately. Exercise [Stop browser access](../platform/STOP.md)
and its retained metadata. Recheck the live policy and every recipient
before making any certification. A local copy check makes no submission.

The source description is prepared for unreleased 0.2.0 and requires the matching local host and dependencies. Verify zero label reads and zero model access by default, explicit per-model roles and images, bounded opt-in scrolling and article grouping, the popup decision lifetime and its separate memory-retention behavior. Verify internal screenshot rechecks without claiming redaction. Review SDK checkpoint retirement and permanent replay tombstones separately from extension storage. Keep self-hosted Chromium, network isolation and job/result retention clearly outside the store ZIP.

Copy limits were checked on 20 December 2026 against Google's [listing guidance](https://developer.chrome.com/docs/webstore/best-listing) and [official repository guidance](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/chrome-extensions/references/webstore/store-listing.md). The summary allows 132 characters and detailed copy allows 16,000. Recheck the dashboard before submission. Use plain text, accurate setup requirements and no unsupported ranking, security or performance claims.

## Current source selection check

The extension ZIP now contains 23 allowlisted files. Confirm its build-info against
the exact candidate. Input and navigation require an unselected owned target in an unfocused,
nonminimized window. Check `BACKGROUND_TAB_REQUIRED` refusal and the human recovery
instruction. Explicit handback/offer and witnessed sign-in return may select only
the existing single verified live extension start document. Capture staging needs
explicit permission and must return to that start page before the final input frame.
Retain refused moved/changed/ambiguous cases. This checklist adds no measured result
or physical non-interruption claim.
