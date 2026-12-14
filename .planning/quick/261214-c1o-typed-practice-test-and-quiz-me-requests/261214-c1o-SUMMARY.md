---
phase: 261214-c1o
plan: 01
subsystem: sidepanel-chat
tags: [chat, practice-test, quiz, intent-detection]
requires: []
provides:
  - FA.studyIntent (detect, hasFileText) in lib/study-intent.js
  - routeTypedStudyRequest in sidepanel/panel.js
affects: [sidepanel/panel.js, sidepanel/panel.html, sidepanel/panel.css, package.json]
tech-stack:
  added: []
  patterns: [pure detector module with node export, panel functions sliced into node vm for tests]
key-files:
  created: [lib/study-intent.js, scripts/test-study-intent.js]
  modified: [sidepanel/panel.js, sidepanel/panel.html, sidepanel/panel.css, package.json]
decisions:
  - Typed quiz intent only sets current.quiz = true and lets sendWork continue; it never turns quiz off
  - Practice test is routed only when some attached file has non-blank text
status: complete
commits: 3
plan_head_before: 8c4ab6190f8e1164a8c034cfd25c5b663c16ef7b
plan_head_after: 62aa0d74d7e58d587457452963ba8fd38d37632c
actuals:
  tokens: 14000
  tasks: 3
  commits: 3
---

# Phase 261214-c1o Plan 01: Typed practice test and quiz me requests Summary

Typed "make me a practice test" in the work chat now opens the real graded practice test (when a file has text), typed "quiz me" turns quiz mode on, and both chips show on every assignment.

## Commits

- 4327936 feat(chat): typed practice test requests open the real practice test
- a27b10b feat(chat): typed quiz me requests turn on quiz mode
- 62aa0d7 feat(chat): show practice test and quiz me on every assignment

## What changed

- `lib/study-intent.js`: pure detector. Splits the message into clauses, skips question-word and negated clauses, matches a practice/mock/sample test or exam noun (bare, or after a request verb with up to four filler words), extracts a topic (capped at 120). Input cut to 500 chars. Quiz intent ("quiz me/us", "drill me/us") is checked only after test intent fails. Returns null on any doubt.
- `sidepanel/panel.js`: `routeTypedStudyRequest(msg)` above `sendWork`. Called only for typed input (`!text`). Test intent needs `hasFileText(filesForBrain())`, then pushes the student's message and runs `showPracticeTest()` (a test already exists) or `buildPracticeTest({ topic })`. Quiz intent sets `current.quiz = true` and returns false so chat sends the student's own text with `context.quiz` true.
- `sidepanel/panel.html`: script tag for `lib/study-intent.js`; quiz me chip moved into the primary row (`chat-chip quiz-chip`).
- `sidepanel/panel.css`: removed the rule hiding the practice test chip off tests; the purple `body.studying` rule now covers `.test-chip` and `.quiz-chip`. Flashcards and study plan stay `secondary study`.
- `package.json`: `scripts/test-study-intent.js` appended to `npm test`. Version stays 0.9.0.

## TDD record

- RED 1: suite run before `lib/study-intent.js` existed: 39 FAILED.
- RED 2: "quiz" group before quiz intent: 7 FAILED.
- RED 3: "chips" group before the markup change: 5 FAILED.
- GREEN after each task.

## Full gate

`PATH="$HOME/Projects/focus-agent/.codex/observation-venv/bin:$PATH" npm test` exit 0. Final sections: security 89/89, panel boundary 38/38, background 14/14, google auth 59/59, oauth package 35/35, chat history / coach cache / coursework / study-intent each ALL PASSED. Last lines of the run:

```
✓ panel.js still toggles body.studying only for type test

20 case group(s) run
ALL PASSED
```

Smoke not run: jsdom not installed (nothing installed). Boundary: `git diff --quiet 8c4ab61 -- bridge deploy manifest.json background.js` exits 0.

## Deviations from Plan

None - plan executed as written.

## Not verified (for the orchestrator)

- Live Chrome check was NOT done: reload the unpacked extension, check both chips on a homework assignment, type the trace message with a text file attached, "quiz me on gases", and "when is my test", then open a type "test" assignment (purple chips, flashcards/study plan behind the dots).
- `scripts/harness/panel.html` (smoke-test copy of the panel markup) still has the old quiz chip markup (`secondary study`). Out of this plan's files and smoke can't run here; worth syncing before smoke is next used. The smoke check at scripts/smoke-panel.js:424 (quiz chip visible on a test) still holds either way.

## Known Stubs

None.

## Threat Flags

None. No new endpoints or payload fields; the routed practice test sends only what the chip already sends plus a topic capped at 120 chars.

## Self-Check: PASSED

- lib/study-intent.js, scripts/test-study-intent.js found; commits 4327936, a27b10b, 62aa0d7 are ancestors of HEAD.

## Orchestrator live check (2026-12-14)

Throwaway headless Chrome for Testing 157 with a copy of this tree loaded unpacked (own profile, port 9334; Ben's Chrome untouched), panel opened as a tab, offline coach (no coach code):
- Homework assignment: "practice test" and "quiz me" shown; flashcards and study plan hidden; row wraps to two lines at 400 px.
- Test assignment: both chips shown in the purple test color.
- Trace message with a text file attached: went to the practice-test path (offline rules reply), not plain chat.
- "when is my test": plain chat. "quiz me on gases": quiz mode on. "make me a practice test" with no file text: plain chat.
- No page errors.
Not covered: a real practiceTest call through the hosted coach (needs a coach code the guard keeps out of reach), and Ben's own Chrome.

## Server half (same day, outside this repo)

Deployed as a one-file Fly overlay, see ~/Documents/focus-agent-coach-overlay-2026-12-14/README.txt: chat prompt "DO WHAT THEY ASKED" rule, and study chats route to claude-sonnet-5 as "chat:study".
