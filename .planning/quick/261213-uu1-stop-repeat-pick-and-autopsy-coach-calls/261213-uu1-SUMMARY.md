---
phase: 261213-uu1
plan: 01
subsystem: coach
tags: [cache, cost-control, lib/ai.js]
requires: []
provides:
  - "cachedBridgeCall(method, payload, ttlMs) and FA.coachCacheNow clock hook in lib/ai.js"
  - "ClaudeCoach.pick (10 min) and ClaudeCoach.autopsy (60 min) served from an in-memory cache"
affects: [sidepanel/panel.js refreshAll render path (unchanged, now cheaper)]
tech-stack:
  added: []
  patterns: ["in-memory promise cache keyed on JSON payload", "injected clock hook for tests"]
key-files:
  created: [scripts/test-coach-cache.js]
  modified: [lib/ai.js, package.json]
decisions:
  - "Cache key is the exact JSON payload, so any real change refetches immediately"
  - "Failures are deleted from the cache (only if the entry is still the same one); chat stays uncached"
  - "Cache clock is FA.coachCacheNow, not Date.now, so tests don't shift hoursLeft in the payload"
metrics:
  duration: "~10 min"
  completed: 2026-12-13
status: complete
actuals:
  tokens: 6000
  tasks: 2
  commits: 2
plan_head_before: 127237c3293afe78ea0f423dfb50590098fa1de6
plan_head_after: 2513825c47c4d1c42bc2827e3aab64eb2b43543f
---

# Phase 261213-uu1 Plan 01: Stop repeat pick and autopsy coach calls Summary

In-memory promise cache in lib/ai.js so identical pick/autopsy payloads reuse one hosted answer (pick 10 min, autopsy 60 min), concurrent duplicates share one request, and failures and chat are never cached.

## Commits

| Task | Commit | Message |
|------|--------|---------|
| 1 RED | 1100fe5 | test(coach): add failing tests for cached pick and autopsy calls |
| 2 GREEN | 2513825 | fix(coach): cache identical pick and autopsy calls |

## RED output (before the fix)

Failed as planned: cases 1, 2, 4, 6, 8 plus the last check of cases 3 and 5 (10 FAILED, exit 1). Guard checks (rest of 3, rest of 5, case 7) passed.

```
✗ 1: five identical picks make one fetch — fetches: 5
✗ 1: all five get the same reason — bridge pick #1 | ... | bridge pick #5
✗ 2: two simultaneous identical picks make one fetch — fetches: 2
✗ 3: going back to the original list is still cached — fetches: 1
✗ 4: still cached at 9m59s — fetches: 1
✗ 5: the good answer is cached — fetches: 1
✗ 6: same sessions make no new fetch — fetches: 1
✗ 6: same insights come back
✗ 6: still cached at 59 minutes — fetches: 1
✗ 8: the newest list is still cached — fetches: 1
10 FAILED
```

## Full npm test result (GREEN), exit 0

Per-suite final lines, in chain order:

```
security_tests.py        89/89 passed
test-panel-boundary.js   38/38 passed
test-background.js       14/14 passed
test-docops.js           ALL PASSED
test-google-auth.js      59/59 executed Google auth cases passed
test-oauth-package.js    35/35 OAuth package cases passed
test-chat-history.js     ALL PASSED
test-coach-cache.js      ALL PASSED
```

Coach-cache suite tail:

```
✓ 8: five new lists make five fetches — fetches: 5
✓ 8: the newest list is still cached — fetches: 0
✓ 8: the oldest list was evicted (max 4 entries) — fetches: 1

ALL PASSED
```

## Acceptance checks

- `function cachedBridgeCall(` = 1; `cachedBridgeCall("pick"` = 1; `cachedBridgeCall("autopsy"` = 1
- `bridgeCall("pick"` = 0; `bridgeCall("autopsy"` = 0 (case-sensitive)
- `FA.coachCacheNow` = 2 (>= 1); `chrome.storage` = 2 (nothing persisted)
- Test file requires only `path` (repo files load through the path loop)
- `git diff --name-only 127237c HEAD -- . ':!.planning'` = lib/ai.js, package.json, scripts/test-coach-cache.js
- No file deletions in either commit. Not pushed, version unchanged (0.9.0).

## Deviations from Plan

None - plan executed exactly as written. (The test script uses only `path`, not `fs`; the plan's acceptance line allowed fs and path but nothing needed fs.)

## Known Stubs

None.

## Threat Flags

None. The sent payload is unchanged and nothing is persisted.

## Not verified

- No live check against the hosted coach or the running panel. The behavior is proven with stubbed fetch and an injected clock only.
- Per-page cache: panel, popup and background each load lib/ai.js, so the popup still makes its own call (known, out of scope).

## Self-Check: PASSED

- scripts/test-coach-cache.js, lib/ai.js, package.json exist and changed as listed
- Commits 1100fe5 and 2513825 are on fix/chat-assignment-history
