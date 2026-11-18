# 002: Keep UI policy and continuity witnesses in the browser

Date: 2026-11-18. Supersedes the worker-memory-only recovery limitation in 001,
without replacing the native-host broker or adopting disk tab identifiers.

Decision: add tab-scoped declarative session rules before task navigation, append
CSP sandbox/Permissions Policy rather than relaxing site headers, and retain Fetch
as an additional document/auth/response guard. Serialize rule updates so late cleanup
cannot delete newly allocated IDs. Keep service-worker bypass explicit. Accept the
additional HTTP(S) host permissions as a reviewable source change, not a silent
store-package change.

Reason: Fetch-only modified headers passed renderer feature restrictions but failed
the browser-modal sandbox probe. Browser-held rules passed the real adversarial
fixture and survive worker loss. Main-world shims, global profile permission changes,
OS focus restoration and a TLS proxy had weaker trust/compatibility properties.
See RESEARCH.md and BROWSER-BOUNDARIES.md for experiments, failures and limitations.

For worker recovery, retain minimal trusted storage.session witnesses and verify
live target identity, original window, unchanged environment/settings and retained
browser rules. Always require human handback and a fresh observation. Do not persist
input tokens or operations. Do not restore ownership from disk URLs/titles/tab IDs.
A committed release clears the witness before detaching; malformed/duplicate witness
records fail closed. Chrome restart clears the witness and returns safe failure.

Costs: suppressed dialog/download semantics, denied popup OAuth/device ceremonies,
restricted MIME/service-worker workflows, broader installation grants and per-request
mediation. Document-origin policy is not network/DLP/account isolation. Native UI
outside the tested mechanism remains unsupported. Physical-human evidence is still
pending; contaminated headed observation is retained as NEEDS_REVIEW. No continuous
monitoring, new resident daemon or new npm dependency was introduced.
