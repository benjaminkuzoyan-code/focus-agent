---
phase: quick-261214-uyp
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - scripts/test-autopsy-gate.js
  - sidepanel/panel.js
  - sidepanel/panel.html
  - package.json
autonomous: true
requirements: [UYP-R1, UYP-R2, UYP-R3, UYP-R4, UYP-R5]

estimate:
  tokens: 45000
  raw_tokens: 45000
  tasks: 2
  confidence: low

must_haves:
  truths:
    - "With the smarter coach on and 3+ logged sessions, booting the panel and pressing the refresh button (including after a new session is logged) while the You tab is closed sends 0 autopsy requests to the coach"
    - "Opening the You tab with 'Your patterns' collapsed, and refreshing there after new session data, sends 0 autopsy requests"
    - "Expanding 'Your patterns' on the You tab sends exactly 1 autopsy request and the fold shows the coach's 🧠 insight lines"
    - "Refreshing while the fold stays open on the You tab, inside the 60-minute cache window and with unchanged data, sends no new autopsy request and the 🧠 lines stay"
    - "Coming back to the You tab with the fold still open after new data sends exactly 1 request; collapsing the fold stops further requests"
    - "Stat cards, the local (non-coach) pattern lines and the charts still render on every refresh, whatever the view or fold state"
    - "lib/ai.js is unchanged (cachedBridgeCall + AUTOPSY_TTL_MS kept), npm test runs scripts/test-autopsy-gate.js and passes, and the failing-test commit comes before the fix commit"
  artifacts:
    - path: "scripts/test-autopsy-gate.js"
      provides: "jsdom test: boots the real working-tree panel with a fake coach server and counts outbound POST /coach bodies whose method is autopsy across closed tab, collapsed fold, expand, cached refresh, return-to-tab and re-collapse steps"
    - path: "sidepanel/panel.js"
      provides: "loadCoachPatterns() gate (smarter coach, 3+ sessions, view === 'you', #patterns-fold open); renderStats keeps local insights + charts and calls the gate; showView('you') and the fold's toggle event call the gate"
    - path: "sidepanel/panel.html"
      provides: "the Your patterns <details> carries id=\"patterns-fold\""
    - path: "package.json"
      provides: "npm test runs node scripts/test-autopsy-gate.js before npm run smoke"
  key_links:
    - from: "sidepanel/panel.js"
      to: "sidepanel/panel.html"
      via: "loadCoachPatterns reads $(\"patterns-fold\")?.open; a toggle listener on #patterns-fold calls it on expand"
      pattern: "patterns-fold"
    - from: "sidepanel/panel.js"
      to: "lib/ai.js"
      via: "loadCoachPatterns -> FA.coach.autopsy -> cachedBridgeCall(\"autopsy\", ..., AUTOPSY_TTL_MS)"
      pattern: "function loadCoachPatterns"
    - from: "package.json"
      to: "scripts/test-autopsy-gate.js"
      via: "npm test chain"
      pattern: "test-autopsy-gate\\.js"
---

<objective>
Stop the paid coach `autopsy` call from running on every list refresh. It should only run when the student can actually see its output: the "Your patterns" fold on the 📈 You tab.

Purpose: `refreshAll()` (boot, the refresh button, portal tab loads, commitments, done flow) always calls `renderStats()`, and `renderStats()` calls `FA.coach.autopsy(...)` whenever the smarter coach is on and there are 3+ sessions, even if the student never opens the You tab. Its only output is the `#autopsy` lines inside the collapsed "Your patterns" fold. The lib/ai.js cache (60 min, keyed on the whole payload) only dedupes identical payloads inside one panel instance, so every panel open and every new logged session still costs a paid call and counts against the code's daily cap. This is a cost and noise fix (UYP-R1). It is not a flood.

Output: a scenario test in npm test, committed red first (UYP-R4), then a small gate in sidepanel/panel.js plus an id on the fold (UYP-R1, UYP-R2). lib/ai.js and its cache stay untouched (UYP-R3). No other behavior changes, no push, this worktree only, no browser windows (UYP-R5).

Requirement IDs (quick task, defined here):
- UYP-R1: the remote autopsy call happens only when view === "you" AND the Your patterns fold is open: on expand, on refresh while it stays open and visible, and on coming back to the You tab with the fold still open.
- UYP-R2: local (MockCoach) pattern lines, stat cards and charts keep rendering on every refresh exactly as now.
- UYP-R3: keep the existing lib/ai.js cache (cachedBridgeCall, AUTOPSY_TTL_MS = 60 min). No edits to lib/ai.js.
- UYP-R4: test-first. A new script counts outbound autopsy requests. The failing test is committed before the fix, then wired into npm test.
- UYP-R5: npm test stays green, no other behavior changes, work only in this checkout on branch claude/cleanup-fixes, no push, no browser windows.

Facts checked at planning time (HEAD c241e13, branch claude/cleanup-fixes, clean tree):
- The call is at sidepanel/panel.js:3924, inside `renderStats(sessions, commitments)` (starts at 3894). The brief said ~3846; it moved. Guard: `FA.coachBrain === "claude" && sessions.length >= 3`. This is the only `FA.coach.autopsy(` call site in the repo.
- `refreshAll()` (panel.js:300) calls `renderStats` unconditionally. The boot IIFE (panel.js ~4338) runs `FA.initCoach()` before `refreshAll()`, so with a live coach the boot itself fires autopsy.
- The fold is `<details class="fold">` with `<summary>Your patterns</summary>` at sidepanel/panel.html:251-260 (brief said ~247-255). It has no id and is collapsed by default. `#autopsy` and the hours/distraction charts live inside it. Stat cards and the daily chart sit above it.
- lib/ai.js:536 `AUTOPSY_TTL_MS = 60 * 60 * 1000`, `cachedBridgeCall` at ~549 (brief said ~521-544, close). ClaudeCoach.autopsy is at lib/ai.js:1101.
- `showView(name)` (panel.js:57) sets the module-level `view` (declared panel.js:27 as `let view = "list"`). Dock tab `data-view="you"` calls `showView("you")`.
- jsdom 25.0.1 is installed and fires the `toggle` event on `<details>` for both a `.open = true` property set and a `<summary>` click (probed).
- scripts/test-voice-gate.js already boots the real panel with a fake coach server (`/health`, POST `/coach`) and is the harness to copy.
</objective>

<execution_context>
@~/.claude/gsd-core/workflows/execute-plan.md
@~/.claude/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/STATE.md
@.claude/CLAUDE.md
@sidepanel/panel.js
@sidepanel/panel.html
@lib/ai.js
@scripts/test-voice-gate.js
@package.json

<interfaces>
Code the executor needs, pulled from the codebase so it doesn't have to search.

sidepanel/panel.js (HEAD c241e13):
- line 27: `let view = "list";` in the "State" block (other state lets sit right above it).
- line 57: `function showView(name) { view = name; ...toggle .view/.dock .tab active...; if (name === "chat") ...; ...; window.scrollTo({ top: 0 }); }`
- lines 67-74: dock tab click wiring (`document.querySelectorAll(".dock .tab").forEach(...)`).
- line 300: `async function refreshAll()` reads sessions + commitments, then calls `renderStats(sessions, commitments)` among other renders.
- lines 3894-3940: `function renderStats(sessions, commitments)`. It builds 3 `.stat-card`s in `#stat-cards`, defines an inline `renderInsights(lines, fromClaude)` closure that clears `#autopsy` and appends one `div.insight` per line (textContent, "🧠 " prefix when fromClaude), calls `renderInsights(new FA.MockCoach().autopsy(sessions, commitments), false)`, then:
  `if (FA.coachBrain === "claude" && sessions.length >= 3) { Promise.resolve(FA.coach.autopsy(sessions, commitments)).then((lines) => renderInsights(lines, true)).catch(() => {}); }`
  It then renders `#chart-daily`, `#chart-hours`, `#chart-distract-trend`, `#chart-distract-sites`, `#distract-cost`.
- line 4074: `$("refresh-btn").addEventListener("click", reloadFromPortal);` and `reloadFromPortal()` adds class `spinning` to `#refresh-btn` before awaiting `loadAssignments()` + `refreshAll()`, then removes it.

lib/ai.js (do NOT edit): ClaudeCoach.autopsy(sessions, commitments) returns MockCoach lines when sessions < 3, otherwise posts `{ method: "autopsy", payload: { data } }` to `${bridgeUrl}/coach` via `cachedBridgeCall("autopsy", { data }, AUTOPSY_TTL_MS)` and returns `r.insights` (max 5). On failure it returns the MockCoach lines. The payload is aggregates of the last 30 sessions plus kept/missed commitment counts, so logging a new session changes the payload and misses the cache.

Coach health: `FA.initCoach()` makes `FA.coachBrain = "claude"` when GET `${bridgeUrl}/health` returns `{ ok: true, ... }` with `who` set (auth on), for example `{ ok: true, auth: true, who: "amy", role: "student", hosted: true }` for token `student-code` (the fake in scripts/test-voice-gate.js).

Session record shape (lib/storage.js header): `{ id, assignmentId, title, course, startedAt, endedAt, plannedMin, actualMin, distractions, checkins }`, stored under chrome.storage.local key `sessions`. `FA.store.getSessions()` reads it fresh on every `refreshAll()`, and nothing in panel.js listens for `sessions` changes.
</interfaces>
</context>

<tasks>

<task type="tracer" tdd="true">
  <name>Task 1: RED: end-to-end autopsy-gate test through the real panel (commit failing test only)</name>
  <files>scripts/test-autopsy-gate.js</files>
  <precondition>node_modules/jsdom exists (jsdom 25.x, already locked in package-lock.json). If it is missing, stop and report. Do not run npm install.</precondition>
  <read_first>scripts/test-voice-gate.js (copy its openPanel harness: fake chrome.*, VirtualConsole capture, JSDOM boot, fixture seeding, script loading, waitFor/sleep, check/results reporting); sidepanel/panel.html lines 245-262 and 425-433 (fold markup, dock tabs); sidepanel/panel.js lines 270-320 and 3894-3940</read_first>
  <behavior>
    - Booting the panel with the smarter coach on and 4 sessions, pressing refresh, logging a 5th session and refreshing again while on the today view: 0 autopsy requests in total
    - Opening the You tab (fold collapsed), logging a 6th session and refreshing: 0 new requests
    - Clicking the Your patterns summary to expand: exactly 1 new request, and #autopsy shows "🧠 bridge insight A"
    - Refreshing with the fold open and no data change: 0 new requests (cache), and the 🧠 line is still shown
    - Going to the today view with the fold left open, logging a 7th session and refreshing: 0 new requests, total sessions card shows 7
    - Clicking back to the You tab (fold still open): exactly 1 new request, 🧠 line shown
    - Collapsing the fold, logging an 8th session and refreshing on the You tab: 0 new requests
    - Total autopsy requests at the end: exactly 2; no uncaught errors
  </behavior>
  <action>
Create scripts/test-autopsy-gate.js (plain node + jsdom, CommonJS, same style as scripts/test-voice-gate.js) for UYP-R4. Start with a header comment: the file path, what it proves (the paid coach autopsy call runs only while "Your patterns" is open on the You tab, and the lib/ai.js cache still absorbs repeat refreshes), why it exists (renderStats used to call it on every refreshAll even if the You tab was never opened, and its only output is that fold), how it works (boots the REAL working-tree panel in jsdom with a fake coach server and counts outbound POST /coach bodies whose method is "autopsy"; each closed-state step first logs a new session so a fresh payload would miss the 60-minute cache, which means the cache cannot hide an ungated call), and `Run: node scripts/test-autopsy-gate.js   (part of npm test)`.

Harness: copy openPanel from scripts/test-voice-gate.js and cut it down to one scenario. Keep the fake chrome.storage.local (get/set/remove + onChanged emit), the tabs/windows/runtime/scripting/identity/alarms stubs, VirtualConsole error capture, window.matchMedia, navigator.clipboard, navigator.locks, scrollTo, window confirm returning false, and unhandled rejection capture on both process and window. Leave out the voice samples, the FA.google.readDoc override, SCEN and the canary. BRIDGE is "https://coach.example.test". The fetch stub records every call. A URL ending "/build.json" throws (developer checkout). "/health" returns json of ok true, auth true, who "amy", role "student", hosted true. A POST to "/coach" parses the body, pushes `{ method, payload }` onto a `coach` array, and returns ok true with result `{ insights: ["bridge insight A"] }` for method "autopsy". Every other method gets ok false with error "not mocked". Any other URL throws "blocked: " + url.

Seeding, before any panel script runs: assignmentsCache from the fixture (same seed-window approach as voice-gate: eval adapters/schema.js + scripts/fixtures/mock-assignments.js, then `FA.adapters.mock.fetchAssignments()`, source "blackbaud", fetchedAt now). settings = `{ bridgeUrl: BRIDGE, bridgeToken: "student-code" }`. commitments = []. sessions = 4 records from a `makeSession(i)` helper: id "s"+i, assignmentId "a"+i, title "Session "+i, course "Precalculus", startedAt = Date.now() minus (i+1) days minus 30 minutes, endedAt = startedAt + 25 minutes, plannedMin 25, actualMin 20 + i, distractions i % 3, checkins []. Then load the panel scripts in panel.html order, like voice-gate.

Helpers: `autopsyCount()` = number of coach entries with method "autopsy". `logSession()` appends `makeSession(nextIndex)` through `window.chrome.storage.local.set({ sessions: [...store.sessions, rec] })`. `refresh()` clicks #refresh-btn, waits until #refresh-btn no longer has class "spinning", then sleeps 400 ms. `fold` = `$("autopsy").closest("details")`. Do NOT select it by a new id: the test must run unchanged at HEAD. `summary` = `fold.querySelector("summary")`. `coachShown()` = #autopsy textContent includes "🧠 bridge insight A". `totalSessions()` = textContent of the third `#stat-cards .stat-value`. `tab(name)` clicks `.dock .tab[data-view="<name>"]`. Every delta check reads the count before the step and compares after.

Steps and checks. Use exactly these check names; the RED gate greps them. Each check appends "✓ name" or "✗ name — detail" like voice-gate.
1. Boot: waitFor (8 s) until `#today-list .card` exists and `FA.coachBrain === "claude"`, then sleep 500. Check `boot: coach is the smarter coach`. Check `boot: local stats and patterns render` (3 `#stat-cards .stat-card`, at least 1 `#autopsy .insight`, #chart-daily and #chart-hours innerHTML non-empty).
2. On the today view: refresh(), logSession() (5th), refresh(). Check `today view: local stats follow new sessions` (totalSessions() === "5"). Check `today view: 0 autopsy requests after boot and refreshes` (autopsyCount() === 0, detail = the count).
3. tab("you"), sleep 400. Check `you view open, patterns fold collapsed` (#view-you has class active and fold.open is false). logSession() (6th), refresh(). Check `you view, fold collapsed: 0 new autopsy requests` (delta 0).
4. summary.click(), waitFor (3 s) until the count rises, sleep 300. Check `expand fold: exactly 1 new autopsy request` (delta === 1). Check `expand fold: coach insights shown` (waitFor coachShown, 3 s).
5. refresh(). Check `refresh with fold open: 0 new autopsy requests (cache)` (delta 0). Check `refresh with fold open: coach insights still shown` (waitFor coachShown).
6. tab("list"), sleep 400, logSession() (7th), refresh(). Check `today view, fold left open: 0 new autopsy requests` (delta 0 AND fold.open still true). Check `today view, fold left open: local stats still update` (totalSessions() === "7").
7. tab("you"), waitFor (3 s) until the count rises, sleep 300. Check `back on you view with fold open: exactly 1 new autopsy request` (delta === 1). Check `back on you view: coach insights shown` (waitFor coachShown).
8. summary.click(), sleep 300, logSession() (8th), refresh(). Check `fold collapsed again: 0 new autopsy requests` (delta 0 AND fold.open false).
9. Check `total paid autopsy requests: 2` (autopsyCount() === 2, detail = the count). Check `no uncaught errors` (detail = first 300 chars of joined errors).
Print the results, then "PASS autopsy gate" or "<n> FAILED". Close the window and exit 1 on any ✗ or on a thrown error (top-level catch prints it and exits 1).

RED gate (no source edits yet). Run: `out=$(node scripts/test-autopsy-gate.js 2>&1); rc=$?; tail -n 40 <<<"$out"; [ "$rc" -eq 1 ] && grep -qF "✗ today view: 0 autopsy requests after boot and refreshes" <<<"$out" && grep -qF "✗ you view, fold collapsed: 0 new autopsy requests" <<<"$out" && grep -qF "✗ expand fold: exactly 1 new autopsy request" <<<"$out" && grep -qF "✗ back on you view with fold open: exactly 1 new autopsy request" <<<"$out" && grep -qF "✓ boot: coach is the smarter coach" <<<"$out" && grep -qF "✓ boot: local stats and patterns render" <<<"$out" && grep -qF "✓ refresh with fold open: 0 new autopsy requests (cache)" <<<"$out" && grep -qF "✓ no uncaught errors" <<<"$out" && git diff --quiet HEAD -- lib sidepanel package.json && echo RED-FOR-THE-RIGHT-REASON`. It must print RED-FOR-THE-RIGHT-REASON. If a ✓ line in that gate fails at HEAD, the harness is wrong: fix the harness, never the product, at this step. Then commit ONLY scripts/test-autopsy-gate.js as `test(panel): autopsy may only run with Your patterns open on the You tab`. Do not add it to package.json yet. That happens with the fix, so npm test stays green at every commit.
  </action>
  <verify>
    <automated>out=$(node scripts/test-autopsy-gate.js 2>&1); rc=$?; tail -n 40 <<<"$out"; [ "$rc" -eq 1 ] && grep -qF "✗ today view: 0 autopsy requests after boot and refreshes" <<<"$out" && grep -qF "✗ expand fold: exactly 1 new autopsy request" <<<"$out" && grep -qF "✓ boot: local stats and patterns render" <<<"$out" && grep -qF "✓ no uncaught errors" <<<"$out" && git diff --quiet HEAD -- lib sidepanel package.json && subj=$(git log -1 --format=%s) && grep -q '^test(panel): ' <<<"$subj" && echo RED-FOR-THE-RIGHT-REASON</automated>
  </verify>
  <done>
    - scripts/test-autopsy-gate.js exists, boots the real panel, and at HEAD exits 1 with the four ✗ gating lines while the boot, local-render, cache and no-errors ✓ lines pass
    - The latest commit is `test(panel): ...` and holds only scripts/test-autopsy-gate.js; lib/, sidepanel/ and package.json are untouched
  </done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: GREEN: gate the coach autopsy on "You view + Your patterns open", wire the test into npm test</name>
  <files>sidepanel/panel.html, sidepanel/panel.js, package.json</files>
  <read_first>sidepanel/panel.js lines 15-75 and 3894-3945; sidepanel/panel.html lines 249-260; package.json</read_first>
  <behavior>
    - Every check in scripts/test-autopsy-gate.js passes (PASS autopsy gate)
    - Full npm test (security, boundary, background, docops, google-auth, oauth-package, chat-history, coach-cache, coursework, study-intent, missing-flags, friends-panel, voice-gate, autopsy-gate, smoke) passes
  </behavior>
  <action>
Implement UYP-R1 and UYP-R2 with the smallest change, matching the file's existing style.

sidepanel/panel.html: add `id="patterns-fold"` to the `<details class="fold">` whose summary is "Your patterns" (currently line 251). Change nothing else. It stays collapsed by default (no `open` attribute).

sidepanel/panel.js:
- In the State block, right after `let view = "list";`, add `let statsInput = null;` with a short trailing why-comment: the last sessions/commitments renderStats saw, so the patterns fold can ask the coach later without re-reading storage.
- Lift the inline `renderInsights` closure out of renderStats into a top-level `function renderPatternInsights(lines, fromClaude)` placed directly above renderStats. Keep the same body: clear #autopsy, one div.insight per line, textContent only, "🧠 " prefix when fromClaude.
- In renderStats: keep the stat cards exactly as is. Call `renderPatternInsights(new FA.MockCoach().autopsy(sessions, commitments), false)`. Set `statsInput = { sessions, commitments }`. Replace the whole `if (FA.coachBrain === "claude" && sessions.length >= 3) { ... }` block with one `loadCoachPatterns();` call. Leave every chart line below it unchanged (UYP-R2).
- Add a top-level `function loadCoachPatterns()` right after renderPatternInsights, with a 2-3 line why-comment: the coach autopsy is a paid call whose only output is the "Your patterns" fold, so it runs only while the student can see that fold; lib/ai.js still dedupes identical payloads for an hour. Body: return early unless all of these hold: `FA.coachBrain === "claude"`, statsInput is set, `statsInput.sessions.length >= 3`, `view === "you"`, and `$("patterns-fold")?.open === true`. A missing fold means no call (fail closed). Then run the same chain as before on statsInput's sessions and commitments: Promise.resolve(FA.coach.autopsy(sessions, commitments)), then renderPatternInsights(lines, true), with a `.catch(() => {})`.
- Wiring, two call sites only:
  (a) In showView, after the view/tab class toggles, add `if (name === "you") loadCoachPatterns();`. This covers coming back to the You tab with the fold already open; otherwise a refresh made on another view would leave only the local lines showing.
  (b) A top-level listener next to the dock-tab wiring (after the `.dock .tab` forEach): `$("patterns-fold")?.addEventListener("toggle", ...)` whose handler calls loadCoachPatterns() only when `$("patterns-fold").open` is true (expand, not collapse).
- Do not touch lib/ai.js (cachedBridgeCall and AUTOPSY_TTL_MS stay as they are, per UYP-R3), MockCoach, lib/charts.js, or any other coach call (pick, panicPlan, debrief, etc.) (UYP-R5).

package.json: in the `test` script, insert `node scripts/test-autopsy-gate.js && ` right after `node scripts/test-voice-gate.js && ` (so it runs before `npm run smoke`). No other change.

Run `node scripts/test-autopsy-gate.js` (must print PASS autopsy gate), then the full `npm test` (about 50 s; test-friends-panel repackages dist/, which is gitignored). If anything fails, show the output and fix the product code, not the test's expectations. Commit sidepanel/panel.html, sidepanel/panel.js and package.json as `fix(panel): ask the coach for patterns only when Your patterns is open`. Do not push.

Grep gates (run after the edit; baselines measured at HEAD c241e13):
- `grep -c 'id="patterns-fold"' sidepanel/panel.html` [HEAD=0 EXPECT=1]
- `grep -c 'test-autopsy-gate.js' package.json` [HEAD=0 EXPECT=1]
- `awk '/^function loadCoachPatterns\(/,/^}/' sidepanel/panel.js | grep -c 'FA.coach.autopsy('` [HEAD=0 EXPECT=1]
  </action>
  <verify>
    <automated>node scripts/test-autopsy-gate.js && npm test && [ "$(grep -c 'id="patterns-fold"' sidepanel/panel.html)" -eq 1 ] && [ "$(grep -c 'test-autopsy-gate.js' package.json)" -eq 1 ] && [ "$(awk '/^function loadCoachPatterns\(/,/^}/' sidepanel/panel.js | grep -c 'FA.coach.autopsy(')" -eq 1 ] && git diff --quiet c241e13 -- lib && subjs=$(git log --format=%s c241e13..HEAD) && grep -q '^test(panel): ' <<<"$subjs" && last=$(git log -1 --format=%s) && grep -q '^fix(panel): ' <<<"$last" && echo GREEN</automated>
  </verify>
  <done>
    - scripts/test-autopsy-gate.js prints PASS autopsy gate: 0 requests with the You tab closed or the fold collapsed, exactly 1 on expand, none on a cached refresh, 1 on returning with the fold open, 2 in total
    - Full npm test passes and its output was shown
    - lib/ai.js unchanged since c241e13; the `test(panel): ` commit comes before the `fix(panel): ` commit; nothing pushed
  </done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| panel -> hosted coach server | Aggregated session data (course, start hour, weekday, planned/actual minutes, distractions, mood, kept/missed commitment counts) leaves the device in the autopsy payload, billed per token and counted against the access code's daily cap |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-uyp-01 | Information Disclosure | sidepanel/panel.js renderStats -> FA.coach.autopsy | medium | mitigate | Data minimization: loadCoachPatterns sends the payload only when view === "you" and #patterns-fold is open. test-autopsy-gate proves 0 requests on boot, refreshes and new sessions while the tab is closed or the fold collapsed. |
| T-uyp-02 | Denial of Service | coach per-code DAILY_CAP / token spend | medium | mitigate | Same gate, plus the unchanged lib/ai.js 60-minute payload cache. The test proves a refresh with the fold open and unchanged data makes no new request. |
| T-uyp-03 | Tampering | test vacuity (cache hiding an ungated call) | medium | mitigate | Every closed-state step logs a new session first, so an ungated call would miss the cache and be counted. Delta checks per step, positive controls (expand = 1, return = 1, 🧠 lines shown), and a RED gate that needs specific ✗ and ✓ lines plus an untouched source tree. |
| T-uyp-04 | Elevation of Privilege | gate inputs | low | mitigate | Fail closed: a missing #patterns-fold (optional chaining) or a rules brain means no call. The gate reads live DOM/view state, not stored settings. |
| T-uyp-SC | Tampering | npm/pip/cargo installs | high | accept | No package installs. jsdom is already locked in package-lock.json. Any install attempt is out of scope and must stop. |
</threat_model>

<verification>
- `node scripts/test-autopsy-gate.js` prints PASS autopsy gate
- `npm test` passes in full (includes test-friends-panel, test-voice-gate, test-autopsy-gate and the smoke suites)
- `git log --oneline c241e13..HEAD` shows the `test(panel): ` commit before the `fix(panel): ` commit
- `git diff --stat c241e13..HEAD` touches only scripts/test-autopsy-gate.js, sidepanel/panel.js, sidepanel/panel.html, package.json (plus planning docs)
- Nothing pushed; no browser window opened (all checks run in jsdom)
</verification>

<success_criteria>
- The paid autopsy call fires only while the You tab is active and "Your patterns" is expanded (on expand, on refresh while open, on returning to the tab with it open)
- Local pattern lines, stat cards and charts behave exactly as before
- lib/ai.js cache untouched
- Failing test committed first, fix second, npm test green
</success_criteria>

<output>
Create `.planning/quick/261214-uyp-run-autopsy-only-when-your-patterns-is-o/261214-uyp-SUMMARY.md` when done
</output>
