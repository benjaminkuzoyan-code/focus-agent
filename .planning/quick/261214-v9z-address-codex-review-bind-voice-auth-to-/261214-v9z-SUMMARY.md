---
phase: quick-261214-v9z
plan: 01
subsystem: voice-gate / panel / packaging
tags: [privacy, voice, codex-review, tests]
requires: [261214-h15, 261214-uyp]
provides:
  - voice bound to the exact server+code each request uses (lib/ai.js voiceAllowedFor)
  - synchronous auth reset on credential change (FA.resetBridgeAuth, onBridgeSettingsChanged)
  - voice fold empty and honest when gated
  - stale autopsy answers dropped
  - npm test no longer touches dist/
affects: [lib/ai.js, sidepanel/panel.js, sidepanel/panel.html, scripts/package-store.sh]
key-files:
  modified:
    - lib/ai.js
    - sidepanel/panel.js
    - sidepanel/panel.html
    - scripts/package-store.sh
    - scripts/test-voice-gate.js
    - scripts/test-autopsy-gate.js
    - scripts/test-friends-panel.js
decisions:
  - "Bind voice at the sink: bridgeCall sends voice only when FA.bridgeHealth is a dev answer whose sig equals the sig of the exact cfg it loaded for that request; the same cfg feeds URL and X-FA-Token."
  - "Panel drops authorization synchronously (cache first, FA.resetBridgeAuth) at save start and on external settings changes; a failed write leaves the cache ahead of storage, which only keeps the gate closed."
  - "loadCoachPatterns discards an answer only when statsInput changed; a closed fold or changed tab still renders the (correct) lines."
status: complete
completed: 2026-12-14
commits: 7
plan_head_before: 854fa5000ba488c66bc1223ce4fb475066a04bdd
plan_head_after: 553f12a4d67f37e80ecb8170497de0526bc51d43
actuals:
  tokens: 7700
  tasks: 3
  commits: 7
---

# Phase quick-261214-v9z Plan 01: Address Codex review (bind voice auth to server+code) Summary

Voice now leaves only for the exact server+code the current dev health answer was granted for, and any credential change closes the gate before the next request. Three smaller review findings are fixed too (voice fold DOM and copy, stale autopsy answers, npm test overwriting dist/).

## Commits

| Task | Commit | Message |
| ---- | ------ | ------- |
| 1 RED | 63bfa1b | test(voice): voice must not reach a new server or code during a switch |
| 1 GREEN | 6c3aba8 | fix(voice): bind voice to the exact server and code each request uses |
| 2 RED | 073f00f | test(panel): voice fold renders nothing without the gate; stale autopsy answers lose |
| 2 GREEN voice | 19f05ea | fix(voice): voice fold shows nothing without the gate and says samples go to the coach server |
| 2 GREEN autopsy | 8e958f4 | fix(panel): an older autopsy answer never overwrites newer insights |
| 3 RED | 2f662b7 | test(package): npm test must not touch the real dist ZIP |
| 3 GREEN | 553f12a | fix(package): honor FA_DIST_DIR so tests never overwrite dist/ |

## Red runs (failures seen before each fix)

- Task 1 (11 failures): external gate-closed / no voice key / no voiceProfile / canary / role re-checked; slow save gate-closed / no voice key / no voiceProfile / canary; sink no voice key / voiceProfile refused. All positive controls and non-vacuity checks were green.
- Task 2 voice (6 failures): student, no-role, offline, dev-to-student and external "voice fold holds no stored voice"; dev "voice fold says samples go to the coach server". Autopsy: "out-of-order: newest coach insights stay shown" (showed "stale insight OLD").
- Task 3: friends test aborted on the "packager must report" assertion (packager still wrote to dist/); the real ZIP was copied aside and restored byte-for-byte (sha256 prefix f46925f171862d33).

## Results

- Full `npm test`: exit 0, 56 s wall.
- dist/ untouched across the full run (names, sizes, mtimes hash equal before and after; ZIP sha256 prefix still f46925f171862d33).
- Voice, autopsy, boundary (38/38), smoke, chat-history and coach-cache suites all pass.

## Deviations from Plan

None. The plan was executed as written. Small implementation choices inside the plan's discretion: `clearVoiceFold()` also clears `#voice-guide-note`; the sink scenario's non-vacuity check requires writeStep, answerAll and editDoc (no chat is sent there).

Note: the RED run of Task 3 necessarily rewrote dist/ with the old packager; the ZIP was restored with `cp -p` (content and mtime), only dist/'s own directory mtime changed.

## Known Stubs

None.

## Threat Flags

None. T-v9z-09 (server still accepts voiceProfile from student codes) remains accepted and out of scope.

## Self-Check: PASSED

All 7 commits present in `git log 854fa50..HEAD`; modified files exist; `npm test` green.
