# Notes for coding agents

## Tests

- **Stack tests are the default.** `packages/*/test/stack` deploys the real
  Worker, D1, Durable Objects, R2 and queues locally (workerd) and calls them
  over HTTP. They found almost every real bug: D1's 100-bound-value limit,
  Durable Object SQLite quirks, alarm order, scopes and permissions. Test a
  fix or a feature there.
- **Unit tests only for pure functions whose risk is in their inputs**:
  parsers and validators fed many tricky inputs (quote parsing, mail headers,
  SSRF address spellings, mbox splitting, redirect URIs). Write them as
  input → literal expected output tables. Don't add unit tests that restate
  the code: an expected value built with the same helper, a builder echoing its
  fields, a constant or table checked against itself, a mock's canned answer,
  or one happy path the stack tests already cover.
- **Play tests for the browser app** (`packages/*/test/play`, `bun run
  test:play`): the whole app on Effect UI's `TestHost` with `Router.memory`,
  `TestMediaQueries`, a test clock and a fake `CoreApi` (plus a module's
  API, such as `MailApi`) served in memory through `HttpApiBuilder`, so
  bodies and statuses keep the wire format. The harness is
  `@open-workspace/core/testing/play/*`; a module's preload installs its
  client entry.
  Use them for screens: forms and their error sentences, dialogs, read-first
  then Edit, navigation between sections, retries and failures, what a
  permission shows, phone layout chosen by a media query. Select by role and
  label. Fake only the answers; the stack tests cover the server.
- **Stories only for protocol invariants** (`Story`, `Story.explore` from
  `effect/ui/testing`, in `test/play` beside the Plays, whose preload they
  need): where an `update` runs a protocol whose rules span many messages
  and results arriving in any order, such as the composer's saves, sends and
  discards (one write at a time, each naming the version the last answer
  brought back, a lost write written again first, what waits for a save).
  Assert the rule, with `Story.explore` for "in any order", not what one
  message does to a field: Stories of simple updates, and Scenes, restate
  `update`.
- **E2E (Playwright)** only for what needs a real browser: the editor's
  contenteditable, IME, clipboard and drag; the message iframe; pdf.js; the
  service worker and push; passkeys; uploads the Worker processes; CSS-only
  layout and timing; real page loads and chunk loading. Select by role and
  label.
- **Proving a test fails without the fix** is for security fixes and subtle
  bugs, not every change.

## Releases

- Before tagging, plan a real deployment with this checkout's packages:
  `bun scripts/plan-deployment.ts <deployment project>`. Nothing is deployed.
  The tests and `alchemy dev` never deploy to Cloudflare, so what only a
  deploy builds (tokens a module mints, its resources) is checked only there.
