# AnyList integration catalogue

## Integration results

The integration began on `jarryd/develop` at `0970a29`. All 14 server PRs and four client PRs were reviewed. The changes below were ported selectively. The server runs against [client 53fe84f](https://github.com/bobby060/anylist-js/commit/53fe84f) with repeatable compatibility edits in [prepare-client.mjs](../scripts/prepare-client.mjs). See [tool usage](tools.md).

| Source | Integration |
| --- | --- |
| Server #78, #76, #77 and client #18 through #20, #23 | Incremental sync, in-flight refresh protection, request-local selection and a local HTTP/WebSocket test double. The default list fallback was already present. Account snapshots and tokens stay in memory. |
| Server #71 and issue #61 | Single sign-in, setup cleanup, credential change isolation and idle transport handling. |
| Server #69, #70, #74 | HTTP login, consent, token and key checks, Node 24 image and package exclusions. Existing [fork CI and tag rules](fork-policy.md) retained. |
| Server #64, #68, #73 | Fresh lookups, IDs, ambiguity checks, date and duration validation, collection and shopping safeguards. Duplicate creates still fail safely. |
| Server #57 and client #21 | Ingredient sections, notes, photo retention, nutrition and native heading access. |
| Server #72, #58 and client #17 | One membership operation per recipe, tested on decoded messages. Fixed the native method as well. |
| Server #34 and issue #44 | Named categories, groups and safe assignment. The starting branch already included native quantity updates. The upstream category deletion fails readback and the suggested item move can discard fields, so neither path was adopted. |
| Client #1 | Create, rename and confirmed deletion with server readback. |
| Fork features | Account cooldowns, event replacement, bulk ingredient editing, recipe audits, fixed-list profiles, structured shopping results, stores, store filters and remembered rules. |

The automated suite uses synthetic accounts and a local AnyList stand-in. Real service writes remain unverified. The in-memory cooldown follows server retry delays within one process. Disk-backed account caches, fixed snapshot timers and additional speculative download quotas were excluded to preserve privacy and fresh shared-list reads. Alternative OIDC hosting and platform keyrings remain separate deployment options. The local deployment uses Windows credential protection and stdio.

## Original review

Snapshot taken 20 December 2026. The [upstream server](https://github.com/bobby060/anylist-mcp/commit/c5d708c) and our common base were both at 1.9.7 (`c5d708c`). Local HEAD was `272a249` with [anylist-js](https://github.com/bobby060/anylist-js/commit/e16671a) pinned at `e16671a`. The working tree also contained uncommitted `find_items` and `save_items` work. Treat that separately from shipped behaviour.

Scope covers the server's two open issues, 14 open PRs, the client library, and selected changes from the public fork network. Fork discovery used branch tips and selected commit histories. Recommendations assume local Docker over stdio. No candidate was installed or tested locally during this review.

### Original recommendations

1. **Protect shared lists and reduce downloads.** Adapt [#78](https://github.com/bobby060/anylist-mcp/pull/78) first. It keeps the selected list local to each operation, refreshes stale data, shares concurrent login requests and includes a fake AnyList server for offline tests. A batch on one list should never follow a second request onto another list. Test this with two lists, concurrent calls and a change from a phone.
2. **Preserve local privacy and compatibility.** The new client defaults to saving account data. Explicitly set both `userDataFile: null` and `credentialsFile: null` for stdio. Check that no files appear after login and sync. Reconcile [prepare-client.mjs](../scripts/prepare-client.mjs), the Protobuf adapter, socket setup and raw item operations with the new pin. Re-run wire tests and verify reconnects, first reads, failed saves and shutdown before deployment.
3. **Fix recipe and calendar writes.** Port the remaining parts of #68 and #73 below. Test ambiguous names, a write immediately after startup, an impossible date and a 60-minute recipe imported as 3,600 seconds.
4. **Add collection editing, then richer recipe fields.** Verify removal leaves unrelated members intact and edits preserve ingredient headings, notes, photos and nutrition. Use disposable data for any live checks.

### Open server issues

| Issue | Local assessment |
|---|---|
| [#44 Existing quantities](https://github.com/bobby060/anylist-mcp/issues/44) | Committed code rejects unsupported changes. The working tree uses a dedicated quantity operation. Re-read a unit-bearing quantity and check recipe links, prices and notes survive. Avoid delete and recreate. |
| [#61 Setup test client leaks](https://github.com/bobby060/anylist-mcp/issues/61) | HTTP onboarding opens a temporary client. Check cleanup on success and failure when porting #78 or #71. The Windows sign-in form does not use this route. |

### All open server pull requests

| PR | What to take or skip |
|---|---|
| [#78 willie](https://github.com/bobby060/anylist-mcp/pull/78) | Primary integration candidate. Includes much of #76, #71 and #64. Keep the newer test server. Check the new client defaults above. |
| [#77 samstokes](https://github.com/bobby060/anylist-mcp/pull/77) | Already covered by the local constructor's environment fallback. Take the multi-list stdio regression test if missing. |
| [#76 samstokes](https://github.com/bobby060/anylist-mcp/pull/76) | Keep the external-edit test. Reloading on every connect with the old client risks more full downloads. Prefer #78. |
| [#74 willie](https://github.com/bobby060/anylist-mcp/pull/74) | Local Docker already separates build tools and omits dev dependencies. Review CI branch coverage, release gating, Node 24 and HTTP key validation separately. Preserve local client preparation. |
| [#73 willie](https://github.com/bobby060/anylist-mcp/pull/73) | Take recipe duration conversion, calendar validation and missing recipe reporting. Local account tools already call login directly. Recheck list fallback and store matching against both item paths. |
| [#72 willie](https://github.com/bobby060/anylist-mcp/pull/72) | Preferred collection editor. Batches per-recipe operations and updates local cache. Check removal of one from a collection of three. |
| [#71 willie](https://github.com/bobby060/anylist-mcp/pull/71) | Upstream [#75](https://github.com/bobby060/anylist-mcp/pull/75) already closes evicted clients. After #78, check active requests during eviction and setup races. |
| [#70 willie](https://github.com/bobby060/anylist-mcp/pull/70) | HTTP only. Builds on #69. Bind codes and refresh tokens to their client and enforce required verifier and client authentication checks. |
| [#69 willie](https://github.com/bobby060/anylist-mcp/pull/69) | HTTP only. Escape rendered values, restrict cross-site cookies and require verified Google email. Assess both HTTP PRs before exposing the server. |
| [#68 willie](https://github.com/bobby060/anylist-mcp/pull/68) | Take exact-name matching, IDs and ambiguity errors. Preserve local duplicate-create refusal and deletion confirmation. |
| [#64 markwhat1](https://github.com/bobby060/anylist-mcp/pull/64) | Reuse first-write and stale-cache tests after #78. Avoid duplicate fetches. |
| [#58 chriszach-source](https://github.com/bobby060/anylist-mcp/pull/58) | Alternative to #72. Particularly useful test decoding each operation to ensure it contains only the intended recipe ID. |
| [#57 chriszach-source](https://github.com/bobby060/anylist-mcp/pull/57) | Ingredient notes and section headings, nutrition, photo URLs and retention of imported photo IDs. Check readback against client #21. |
| [#34 rkjarve-coder](https://github.com/bobby060/anylist-mcp/pull/34) | Category listing, creation, rename and assignment by name. Local work already assigns by ID. Author reports deletion can return success without removing anything. Leave deletion disabled pending verification. |

### Client library

- [#18](https://github.com/bobby060/anylist-js/pull/18), [#19](https://github.com/bobby060/anylist-js/pull/19) and [#20](https://github.com/bobby060/anylist-js/pull/20) are merged in the client and included in the pin proposed by server #78. They cover incremental sync, refresh errors and heartbeat cleanup. Also review open [#23](https://github.com/bobby060/anylist-js/pull/23) for reads racing an in-flight sync.
- [#17](https://github.com/bobby060/anylist-js/pull/17) limits collection removal to the intended ID. [#21](https://github.com/bobby060/anylist-js/pull/21) addresses [missing heading accessors](https://github.com/bobby060/anylist-js/issues/10). [#1](https://github.com/bobby060/anylist-js/pull/1) proposes list creation, deletion and rename. Review creation first.
- [Issue #22](https://github.com/bobby060/anylist-js/issues/22) maps additional operations. Treat it as research leads. [#13](https://github.com/bobby060/anylist-js/issues/13) tracks lint debt.

### Additional fork work

| Source | Useful contribution |
|---|---|
| [Josephtd8421](https://github.com/Josephtd8421/anylist-mcp/commit/5d08ebc7) | Respect server retry delays and coordinate download limits. Also covers creating the first list, category counts and distinguishing main prices from store prices. Compare with local item tests. |
| [asachs01](https://github.com/asachs01/anylist-mcp/commit/30992e2c) and [jetaylor23](https://github.com/jetaylor23/anylist-mcp/commit/69fa7e76) | Recover cleanly after failed login or HTTP 429. Check cooldown handling after #78 before adding another cache. |
| [djbrinkerhoff](https://github.com/djbrinkerhoff/anylist-mcp/commit/40193bc9) and [Xathrus](https://github.com/Xathrus/anylist-mcp/commit/2a8c8ff5) | Edit existing meal events. The first also lists and edits ingredient lines across recipes with a date filter. |
| [chriszach-source](https://github.com/chriszach-source/anylist-mcp/commit/3fb2936d) | Ingredient editor, recipe style checks, categorisation rules and store-specific category sets. Compare with [Pipas](https://github.com/Pipas/anylist-mcp/commit/aaef7397) for recipe audits. |
| [mathiticus3](https://github.com/mathiticus3/anylist-mcp/commit/0ed23c68) | Structured list results, category sets and bulk updates. Compare response formats with local item tools. [Restricted profiles](https://github.com/mathiticus3/anylist-mcp/commit/209b39c2) are useful for read-only or add-only automation. |
| [rkjarve-coder](https://github.com/rkjarve-coder/anylist-mcp/commit/566014f8) and [sbllrd](https://github.com/sbllrd/anylist-mcp/commit/012b1fe0) | Five- and thirty-minute snapshot alternatives. Defer fixed timers because shared-list changes may stay invisible. |
| [raphaelschnaitl](https://github.com/raphaelschnaitl/anylist-mcp/commit/acff4073) and [linuxmaier](https://github.com/linuxmaier/anylist-mcp/commit/21cd34b7) | OIDC hosting and a keyring launcher respectively. Low priority for Windows stdio. |
