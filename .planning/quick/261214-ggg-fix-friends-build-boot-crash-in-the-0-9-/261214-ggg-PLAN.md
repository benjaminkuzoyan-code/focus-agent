---
phase: quick-261214-ggg
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - scripts/test-friends-panel.js
  - sidepanel/panel.js
  - package.json
autonomous: true
requirements: [GGG-R1, GGG-R2, GGG-R3, GGG-R4]

estimate:
  tokens: 30000
  raw_tokens: 30000
  tasks: 2
  confidence: low

must_haves:
  truths:
    - "Booting sidepanel/panel.html from a freshly built friends ZIP (build.json {\"build\":\"friends\"}) throws no uncaught error or unhandled rejection at startup, on a refresh click, during a settings save, or on reopen"
    - "On the friends build, cached assignments render as cards (more than 0) at startup, after a refresh click and after reopen"
    - "On the friends build, no developer control exists: dev-toggle, dev-mode-row, dev-badge, dev-fold, mode-select, nightly-toggle, autopilot-toggle, auto-done-toggle, voice-drive are absent, no .dev element survives, and saved developer flags are cleared"
    - "Student settings (bridge-url, bridge-token, coach-speaks-toggle, video-frames-toggle) are still written from saved settings on every boot, and saving them still persists"
    - "The developer checkout (no build.json) behaves exactly as before: smoke-panel shows the same pre-existing failures and no new ones"
    - "npm test runs scripts/test-friends-panel.js and passes"
  artifacts:
    - path: "scripts/test-friends-panel.js"
      provides: "jsdom regression test that packages a fresh friends ZIP, extracts it to a fresh temp dir, boots the shipped panel with stubbed chrome APIs and a cached fixture, and checks startup, refresh, settings save and reopen"
    - path: "sidepanel/panel.js"
      provides: "loadAssignments skips dev-only control writes when applyBuildFlag removed them; dev-control listener registrations are null-safe"
    - path: "package.json"
      provides: "test script ends with node scripts/test-friends-panel.js"
  key_links:
    - from: "scripts/test-friends-panel.js"
      to: "scripts/package-store.sh"
      via: "execFileSync bash scripts/package-store.sh --friends, then unzip dist/focus-agent-<version>-friends.zip"
      pattern: "package-store\\.sh"
    - from: "sidepanel/panel.js"
      to: "sidepanel/panel.html"
      via: "applyBuildFlag removes .dev, #dev-mode-row, #dev-badge, #dev-fold and the mode-select row; loadAssignments must tolerate their absence"
      pattern: "applyBuildFlag|loadAssignments"
    - from: "package.json"
      to: "scripts/test-friends-panel.js"
      via: "npm test script"
      pattern: "test-friends-panel"
---

<objective>
Fix the friends-build boot crash in the 0.9.0 side panel, test first.

Root cause (verified at planning time against HEAD c85b616):
- `applyBuildFlag()` in sidepanel/panel.js (~line 4259) runs first in the boot IIFE (~line 4297). On the friends build it removes `.dev, #dev-mode-row, #dev-badge, #dev-fold` and the mode-select settings row.
- The IIFE then calls `loadAssignments()` (~line 172), which writes `.value` / `.checked` on mode-select (line 174), nightly-toggle (177), autopilot-toggle (178) and auto-done-toggle (181) with no null check. Line 174 throws `TypeError: Cannot set properties of null (setting 'value')`. The IIFE has no catch, so a friend sees zero assignment cards. The same throw happens on every ↻ refresh and every reopen.
- Planning-time proof: the old agent-line test, run against a fresh `dist/focus-agent-0.9.0-friends.zip`, failed 6 checks with exactly that TypeError at `loadAssignments ... <anonymous>:174` and 0 cards. With only the four writes guarded (patched scratch copy), the same test passed every check with 12 cards. So the guard fix is enough. Nothing else in the friends boot path crashes.

Purpose: Ben is onboarding 4-5 friends on the friends ZIP. Right now that build shows them nothing.
Output: a new regression test (committed failing first), a null-safe fix in sidepanel/panel.js, and the test wired into `npm test`.

Requirements (quick-task IDs):
- GGG-R1: scripts/test-friends-panel.js builds a fresh friends package via `bash scripts/package-store.sh --friends` so a stale ZIP can't pass. It extracts the package to a fresh temp dir, boots sidepanel/panel.html in jsdom with stubbed chrome APIs and a cached assignment fixture, and asserts three things: no uncaught error, assignment cards render, no dev controls. It is committed while it still fails.
- GGG-R2: loadAssignments skips every settings-control write whose element applyBuildFlag removed, so the friends build boots and renders cards.
- GGG-R3: Every other panel.js access to an element applyBuildFlag removes is null-safe.
- GGG-R4: The test runs in `npm test`, `npm test` passes, and nothing else changes behavior.

Source coverage: GOAL (fix the boot crash) is covered by Tasks 1-2. GGG-R1 is Task 1. GGG-R2, GGG-R3 and GGG-R4 are Task 2. There is no CONTEXT.md or RESEARCH.md for this quick task. The user's description is the spec, and every instruction in it maps to a step below.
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
@scripts/package-store.sh
@package.json

External reference (outside this repo, read-only, do not modify): /Users/benkuzoyan/Projects/focus-agent/scripts/test-friends-panel.js. This is the Oct 7 test from the old agent line for the same bug class. Port it rather than writing from scratch.

Code facts (read at HEAD c85b616, no need to re-derive):
- Elements applyBuildFlag removes, from sidepanel/panel.html:
  - `#dev-badge` (line 25, also `.dev`).
  - Six `.chat-chip.dev` buttons (lines 162-167). They have no ids and dispatch through `data-cmd` (~panel.js 2233), so a removed chip simply never fires.
  - The mode-select row (line 311-317).
  - `#voice-drive` (line 358, `.dev`).
  - `#dev-fold` (line 400), which contains `#dev-mode-row`/`#dev-toggle`, `#nightly-toggle`, `#autopilot-toggle` and `#auto-done-toggle`.
- Every `$()` access in sidepanel/panel.js to those ids, by line:
  - 155, 162, 164, 166: applyRoleUI. Already null-safe, no change.
  - 174, 177, 178, 181: loadAssignments. UNGUARDED writes, these crash.
  - 3319: voice-drive click listener registration.
  - 4083, 4087, 4100, 4104, 4109: listener registrations for mode-select, dev-toggle, autopilot-toggle, nightly-toggle and auto-done-toggle.
  - 4266-4267: applyBuildFlag itself. Already uses optional chaining, no change.
  - lib/*.js and adapters/ never reference these ids.
- The listener registrations run synchronously while panel.js is evaluated, before applyBuildFlag's first await resolves. So the elements still exist then and those lines do not crash today. They get optional chaining anyway (GGG-R3), so a future reorder can't reintroduce this bug.
- `$` is `(id) => document.getElementById(id)` (panel.js line 32).
- scripts/package-store.sh writes `dist/focus-agent-<manifest version>-friends.zip` (currently 0.9.0). It does `rm -f` on the output before zipping, prints `packaged (friends): <path>`, and runs `node scripts/test-oauth-package.js --stage`. It takes about 0.5 s. dist/ is gitignored.
- The ZIP does not include scripts/. The fixture `scripts/fixtures/mock-assignments.js` is read from the repo root. `adapters/schema.js` is read from the extracted package. `FA.adapters.mock.fetchAssignments()` returns 12 items.
- The old test's chrome stubs (storage.local get/set/remove + onChanged, permissions, tabs, windows, runtime, scripting, identity, alarms) plus its window stubs (fetch serves only build.json, matchMedia, confirm, clipboard, navigator.locks, scrollTo) were enough to boot the 0.9.0 panel. Planning-time run: the only failures were the target bug.
- Baseline gates at HEAD: `npm test` exits 0 in about 6 s with plain `python3` (3.9.6) and no special PATH. `node scripts/smoke-panel.js` takes about 4 minutes and has 7 known pre-existing failures that are not part of this task. Don't fix them.
- jsdom 25.0.1 is installed (`node -e "require('jsdom')"` works). `unzip` is at /usr/bin/unzip. No package installs are needed or allowed.
</context>

<tasks>

<task type="tracer">
  <name>Task 1: Port the friends-panel regression test and commit it failing (red)</name>
  <files>scripts/test-friends-panel.js</files>
  <read_first>/Users/benkuzoyan/Projects/focus-agent/scripts/test-friends-panel.js, scripts/package-store.sh, scripts/fixtures/mock-assignments.js, sidepanel/panel.html (lines 20-30, 155-170, 300-320, 350-365, 396-425)</read_first>
  <precondition>`node -e "require('jsdom')"` exits 0 and `command -v unzip` prints a path; sidepanel/panel.js is unchanged from HEAD (`git diff --quiet HEAD -- sidepanel/panel.js`).</precondition>
  <action>
Before touching anything, start the dev-checkout smoke baseline in the background, since it takes about 4 minutes. Run `node scripts/smoke-panel.js > "${TMPDIR:-/tmp}/fa-ggg-smoke-before.txt" 2>&1` while panel.js is still at HEAD. Task 2 compares against it. Don't try to fix its 7 known failures.

Create scripts/test-friends-panel.js by porting the external reference test. This is the end-to-end tracer: one real path through packaging, then extraction, then the shipped panel booting in jsdom. Keep the old test's structure: the header comment (say what the file is for and why it exists, per the project's file-header convention), the shared fake `chrome` + `store` across reopens, `openPanel()`, the `check(name, ok, extra)` results list with ✓/✗ lines, the final PASS/FAILED line, and `process.exit(failed ? 1 : 0)`. Make these changes:

1. Always build fresh (GGG-R1). Remove the `FA_LEARNING_TEST_ARCHIVE` / `FA_LEARNING_TEST_ARCHIVE_SHA` env override completely. That belonged to an old-line harness. Compute the archive path as `dist/focus-agent-<manifest.json version>-friends.zip` under the repo root and `fs.rmSync` it with `force: true` before packaging. Then run `execFileSync("bash", ["scripts/package-store.sh", "--friends"], { cwd: ROOT, encoding: "utf8" })`, which throws on a non-zero exit. Assert the stdout contains `packaged (friends): ` followed by that exact archive path, and that the file now exists. Deleting first means no older ZIP can ever be the thing under test.
2. Extract into a fresh `fs.mkdtempSync(path.join(os.tmpdir(), "focus-friends-panel-"))` with `unzip -q`. Remove only that temp dir on process exit. Assert the extracted build.json says `build: "friends"`, and serve build.json to the panel from the extracted copy, as the old test does.
3. Developer-control list: use the old `DEV_CONTROLS` plus `dev-fold` and `voice-drive`, since applyBuildFlag removes both in 0.9.0. Keep the zero-`.dev`-elements check, the student-controls-present check and the saved-dev-flags-cleared check.
4. Fix the old test's vacuous refresh check. On the 0.9.0 crash it passed because both counts were 0 (observed at planning time). The refresh check must require more than 0 cards AND the same count as startup.
5. Keep the startup, refresh-click, settings-save and reopen sequence, the sleeps and the error capture: process `unhandledRejection`, window `unhandledrejection`, VirtualConsole `jsdomError`, and `console.error`. Name the startup card check `startup: cached assignments render` with `${n} cards` as the extra text.
6. Seed the cache from the repo-root fixture `scripts/fixtures/mock-assignments.js`, which isn't shipped, with `adapters/schema.js` loaded from the extracted package. This matches the old test.
7. Print the archive name and its sha256 in the report header, so a run shows exactly which build it tested.

Don't edit sidepanel/panel.js or package.json in this task. The test is NOT in `npm test` yet, so the gate stays green at this commit.

Run it and confirm it fails for the right reason: the null-deref TypeError in loadAssignments, 0 cards at startup, while the dev-controls-absent checks pass. Commit only scripts/test-friends-panel.js as `test(panel): add friends-build boot regression test (fails until fix)`. The commit body says it reproduces the loadAssignments null deref on the shipped friends ZIP and is wired into npm test with the fix in the next commit. Paste the ✗ lines into the body.
  </action>
  <verify>
    <automated>out=$(node scripts/test-friends-panel.js 2>&1); rc=$?; tail -n 30 <<<"$out"; [ "$rc" -eq 1 ] && grep -q "Cannot set properties of null" <<<"$out" && grep -q "at loadAssignments" <<<"$out" && grep -q "✗ startup: cached assignments render" <<<"$out" && grep -q "✓ startup: developer controls absent" <<<"$out" && git diff --quiet HEAD -- sidepanel/panel.js package.json && echo RED-FOR-THE-RIGHT-REASON</automated>
  </verify>
  <done>scripts/test-friends-panel.js exists and is committed. Running it rebuilds dist/focus-agent-0.9.0-friends.zip, extracts it to a fresh temp dir and exits 1. Its ✗ lines show `TypeError: Cannot set properties of null` at loadAssignments and 0 startup cards, while the dev-controls-absent checks are ✓. panel.js and package.json are unchanged. The smoke baseline is running or finished in `${TMPDIR:-/tmp}/fa-ggg-smoke-before.txt`.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: Null-safe dev-control access in panel.js, wire the test into npm test (green)</name>
  <files>sidepanel/panel.js, package.json</files>
  <read_first>sidepanel/panel.js (lines 150-185, 3315-3325, 4080-4115, 4250-4300)</read_first>
  <behavior>
    - Friends ZIP boot: no uncaught error or unhandled rejection. Cards render at startup (12 with the fixture), after a ↻ refresh (same count) and on reopen.
    - Friends ZIP: every developer control stays absent and saved developer flags stay cleared. That's unchanged behavior, now proven.
    - Friends ZIP reopen: coach-speaks, video-frames and coach link are restored into their controls. This failed before, because the crash came before those writes.
    - Developer checkout (no build.json): every control is still written and wired exactly as before.
  </behavior>
  <action>
Make the fix in sidepanel/panel.js (GGG-R2, GGG-R3). Change only these spots:

1. In loadAssignments (~lines 172-182), the writes to mode-select (value), nightly-toggle (checked), autopilot-toggle (checked) and auto-done-toggle (checked) must skip silently when the element is missing. Use the pattern applyRoleUI already uses a few lines above: look the element up once into a local, then `if (el)` before writing. Add one short why-comment saying that on the friends build applyBuildFlag removes these developer controls before this runs. Leave the bridge-url, bridge-token, video-frames-toggle and coach-speaks-toggle writes strict and unguarded. Those are student controls present in both builds, the test asserts they exist, and a missing one should still fail loudly. The written values and their order don't change.
2. Change the listener registrations for elements applyBuildFlag removes to optional chaining on the lookup (`$("id")?.addEventListener(...)`). That covers voice-drive (~3319), mode-select (~4083), dev-toggle (~4087), autopilot-toggle (~4100), nightly-toggle (~4104) and auto-done-toggle (~4109). Handler bodies stay byte-identical. Today these run before removal, so behavior is identical. This just closes the same bug class if the build-flag removal ever moves earlier.
3. Re-run the audit before finishing. Grep panel.js for each removed id (dev-badge, dev-fold, dev-mode-row, dev-toggle, nightly-toggle, autopilot-toggle, auto-done-toggle, mode-select, voice-drive). Confirm every hit is now guarded, or is already null-safe (applyRoleUI, applyBuildFlag). Don't touch applyBuildFlag, applyRoleUI, the boot IIFE, the data-cmd dev cases, or anything else. No other behavior changes.

Wire the test (GGG-R4). In package.json, append ` && node scripts/test-friends-panel.js` to the end of the existing `test` script. Leave every other script and field unchanged. Note: `npm test` now rebuilds dist/focus-agent-<version>-friends.zip from the working tree, which is the same output as `npm run package:friends`. dist/ is gitignored. Mention this in the summary so Ben knows.

Then prove it:
- `node scripts/test-friends-panel.js` passes (green).
- `npm test` passes, and its output includes the friends-panel PASS line.
- Once the Task 1 smoke baseline has finished, run `node scripts/smoke-panel.js > "${TMPDIR:-/tmp}/fa-ggg-smoke-after.txt" 2>&1`, then compare the ✗ check names before and after with `grep '^✗' FILE | sed 's/ — .*//' | sort`. They must be identical: same 7 pre-existing failures, none new. If a new ✗ appears, stop and report it with the output. The guards can't change dev-checkout behavior because the elements exist there, so a difference means investigate, not paper over.

Commit in two focused commits:
- `fix(panel): skip removed dev controls so the friends build boots`, containing panel.js only. The body states the root cause in one or two lines and lists the guarded spots.
- `test(panel): run friends-build boot test in npm test`, containing package.json only.
  </action>
  <verify>
    <automated>node scripts/test-friends-panel.js && npm test > "${TMPDIR:-/tmp}/fa-ggg-npmtest.txt" 2>&1; rc=$?; tail -12 "${TMPDIR:-/tmp}/fa-ggg-npmtest.txt"; [ "$rc" -eq 0 ] && grep -q "PASS friends panel" "${TMPDIR:-/tmp}/fa-ggg-npmtest.txt" && [ "$(grep -cE '\$\("(mode-select|nightly-toggle|autopilot-toggle|auto-done-toggle|dev-toggle|voice-drive|dev-mode-row|dev-fold|dev-badge)"\)\.' sidepanel/panel.js)" -eq 0 ] && [ "$(grep -c 'node scripts/test-friends-panel.js' package.json)" -eq 1 ] && echo GREEN</automated>
    Gates: unguarded removed-id member access in sidepanel/panel.js [HEAD=10 EXPECT==0]; test wiring count in package.json [HEAD=0 EXPECT==1].
  </verify>
  <done>
- scripts/test-friends-panel.js exits 0 with every check ✓ and more than 0 cards at startup, refresh and reopen.
- `npm test` exits 0 and its output includes the friends-panel PASS line.
- Unguarded direct member access on removed dev-control ids in panel.js is gone. Gate: `grep -cE '\$\("(mode-select|nightly-toggle|autopilot-toggle|auto-done-toggle|dev-toggle|voice-drive|dev-mode-row|dev-fold|dev-badge)"\)\.' sidepanel/panel.js` [HEAD=10 EXPECT==0].
- package.json test script ends with the new test. Gate: `grep -c 'node scripts/test-friends-panel.js' package.json` [HEAD=0 EXPECT==1].
- Smoke-panel ✗ names before and after are identical (7 pre-existing).
- Three commits total on claude/cleanup-fixes. Nothing pushed.
  </done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| build.json flag → panel UI | The friends build must never expose developer controls. Developer mode is Ben's only and is never distributed (product policy). |
| Test harness → local filesystem | The test deletes and rebuilds a dist/ ZIP and extracts it into a temp dir |
| Public git repo | The new test file and anything it embeds are public |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-ggg-01 | Elevation of Privilege | sidepanel/panel.js loadAssignments / listener guards | high | mitigate | The fix only skips writes and listener attachment when an element is missing. It never creates, unhides or re-adds a control. applyBuildFlag and applyRoleUI stay untouched. The test asserts on the shipped friends ZIP, at startup and on reopen, that all 9 dev-control ids are absent, zero `.dev` elements survive, and saved devMode/autopilot/autoDone/nightlyPlan are false. |
| T-ggg-02 | Tampering | scripts/test-friends-panel.js archive under test | medium | mitigate | Every run deletes `dist/focus-agent-<version>-friends.zip`, rebuilds it with `bash scripts/package-store.sh --friends` (which also runs the OAuth package gate), asserts the packager reported that exact path, and extracts into a fresh mkdtemp dir. A stale or hand-edited ZIP can't be the thing that passes. |
| T-ggg-03 | Information Disclosure | test fixture + network stubs | low | mitigate | The only data is the existing synthetic scripts/fixtures/mock-assignments.js. No real student data. The jsdom `fetch` stub serves build.json and throws for every other URL, so the test can't send anything anywhere. |
| T-ggg-04 | Denial of Service | test cleanup (`fs.rmSync`) | low | mitigate | Recursive removal targets only the mkdtemp path the test created. The only other delete is the single gitignored friends ZIP path, which is computed from manifest.json, never from input. |
| T-ggg-SC | Tampering | npm/pip/cargo installs | high | accept | No package installs in this plan. jsdom 25.0.1 is already locked in package-lock.json. Any install attempt is out of scope and must stop. |
</threat_model>

<verification>
- `node scripts/test-friends-panel.js` exits 0. At Task 1's commit it exited 1 with the loadAssignments TypeError, so red then green is recorded in git history.
- `npm test` exits 0 with the new suite at the end. Show the tail of the output.
- `git diff --stat HEAD~3..HEAD` touches only scripts/test-friends-panel.js, sidepanel/panel.js and package.json. `git diff HEAD~3..HEAD -- sidepanel/panel.js` shows only guard changes, with no handler-body or applyBuildFlag edits.
- Smoke-panel ✗ names are identical before and after (7 pre-existing, none new).
- `git status --short` is clean afterwards. dist/ is gitignored. Nothing pushed.
- Live check for Ben, not run by the executor (don't switch his windows): unzip the rebuilt `dist/focus-agent-0.9.0-friends.zip` into a fresh folder, load it unpacked in a spare Chrome profile, open the side panel with cached assignments, and confirm the cards show and there's no Developer section.
</verification>

<success_criteria>
- A friend opening the 0.9.0 friends build sees their assignment cards instead of an empty panel.
- The friends build still exposes no developer controls.
- The regression test builds the real friends package fresh every run, and it runs in `npm test`.
- No other behavior changes. The dev-checkout smoke result and the student-control writes stay as they were.
</success_criteria>

<output>
Create `.planning/quick/261214-ggg-fix-friends-build-boot-crash-in-the-0-9-/261214-ggg-SUMMARY.md` when done. Include:
- The red output (Task 1) and green output (Task 2).
- The `npm test` tail.
- The smoke before/after ✗ comparison.
- The list of guarded spots.
- The note that `npm test` now rebuilds the dist/ friends ZIP.
- The live-check step for Ben.
</output>
