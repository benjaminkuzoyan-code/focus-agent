---
phase: 261213-u6g
plan: 01
subsystem: coach-chat
tags: [chat, coursework, attachments, google-docs, drive-pdf, mathml, cache]
requires:
  - 261213-s45 (chatContextForBrain, chatBrain for both chats)
provides:
  - FA.coursework (lib/coursework.js)
  - FA.chatMatchedCourses (lib/snapshot.js)
  - GET_ATTACHED_LINKS portal message
  - context.courseworkFiles / context.courseworkRead from both chats
affects: [sidepanel/panel.js, content.js, adapters/blackbaud.js, lib/google.js]
tech-stack:
  added: []
  patterns: [injected deps, per-file cache, fixed reason vocabulary, fail-closed host matching]
key-files:
  created: [lib/coursework.js, scripts/test-coursework.js]
  modified: [lib/snapshot.js, adapters/blackbaud.js, content.js, lib/google.js, sidepanel/panel.js, sidepanel/panel.html, package.json]
decisions:
  - "Focus class is not auto-matched: chatMatchedCourses passes null focus, the focused assignment is read on its own"
  - "Solution-set rule is by due date only: a missing or unparsable due date counts as open (fail closed)"
  - "Failed doc export / PDF download is remembered for 6 hours so a teacher doc with export turned off is not retried every question"
metrics:
  duration: "about 1 hour"
  completed: 2026-12-14
status: complete
commits: 3
plan_head_before: 4e06a0b11ed49918ea2a8552c10237e956356db5
plan_head_after: 808e039817c4d8dd205c5f54411d5106b095d444
actuals:
  tokens: 24000
  tasks: 3
  commits: 3
---

# Phase 261213-u6g Plan 01: Coach chat reads attached coursework files Summary

Both chats now read the Google Docs and Drive PDFs attached to the class the student asks about (finished work included, listed on demand through the portal tab), capped to the hosted server's 24 files / 5000 chars / 60000 total, with a plain reason for every file that was not read.

## Commits

| Task | Commit | Subject |
|------|--------|---------|
| 1 (RED) | 02230d9 | test(chat): add failing coursework file tests |
| 1 (GREEN) | 72dea2a | feat(chat): coach chat reads attached coursework files |
| 2 | 808e039 | feat(chat): cache coursework files, read math and scans by eye |
| 3 | none | gate and scope guard only (no code change needed) |

Docs artifacts (this SUMMARY, STATE, PLAN) are not committed; the orchestrator does that.

## RED evidence (before lib/coursework.js existed)

`node scripts/test-coursework.js` exited 1 with 37 failing lines. First lines:

```
✗ tracer: lib/coursework.js loads and defines FA.coursework — Cannot find module '.../lib/coursework.js'
✗ tracer: FA.coursework.LIMITS has the server caps
✗ tracer classify — threw: Cannot read properties of undefined (reading 'classifyLink')
✗ tracer match — threw: FA.chatMatchedCourses is not a function
✗ tracer vague — threw: Cannot read properties of undefined (reading 'create')
✗ tracer precalc — threw: Cannot read properties of undefined (reading 'create')
...
24 case group(s) run
37 FAILED
```

## Full gate

`PATH="$HOME/Projects/focus-agent/.codex/observation-venv/bin:$PATH" npm test` exit 0 (run with the sandbox off).
Inside the sandbox the first run failed only at `python3 scripts/security_tests.py`: `PermissionError: [Errno 1] Operation not permitted` at `s.bind` (local port binding is off in the sandbox, not this change). The rerun outside the sandbox passed every suite in order: security 89/89, panel-boundary 38/38, background ALL PASSED, docops 14/14, google-auth 59/59, oauth-package 35/35, chat-history ALL PASSED, coursework ALL PASSED.

Last lines:

```
✓ expand wiring: sendWork and sendChat both offer the button

25 case group(s) run
ALL PASSED
```

Scope guard: nothing changed under bridge/, deploy/, manifest.json, lib/ai.js, background.js since 4e06a0b; version 0.9.0 in package.json and manifest.json; no origin/feat/chat-attachment-reading; no tracked files under node_modules.

## Module API (for matching against the live trace)

`FA.coursework`: `LIMITS` (files 24, perFile 5000, total 60000, batch 4, scans 10, listed 30, cacheDays 7, timeoutMs 20000), `GOOGLE_FILE_ORIGINS` (drive.google.com, drive.usercontent.google.com, \*.googleusercontent.com), `classifyLink`, `isSolutionSet`, `pickAssignments`, `readingLine`, `mathmlToText`, `create(deps)` -> `{ forQuestion({ assignments, matchedCourses, focus, messages, onReading }), scansIdle() }`.
`forQuestion` returns `{ files, report, needsPermission }`; `report` is null only when nothing was picked (vague question).

`courseworkFiles` rows: `{ assignment, course, title, kind ("gdoc"|"pdf"), truncated, text }`.
`courseworkRead`: `{ classes, files: [{ assignment, course, title, kind, outcome, reason? }], counts: { sent, skipped, failed, pending }, note, moreNotListed? }`. `outcome` is read, read_partly, pending, skipped or failed; `kind` on non-file rows is "link" or "list".

Reason strings (fixed, never an error message):
- solution set for open work, not read
- needs permission
- over the 24-file limit, not read this time
- over the 60000-character total, not sent this time
- no text found
- couldn't open the file
- not a PDF, not read
- Drive wants you signed in
- took too long; will try again next message
- attached files couldn't be listed; open your school portal tab
- long file; only the start was sent
- website, not read / video, not read / portal file, not read / Google Form, not read / Google Sheet, not read / Google Slides, not read / Drive folder, not read / unsupported link, not read
- math images not read: needs permission
- math is in images; reading by eye now, ready on your next message
- scanned pages; reading by eye now, ready on your next message
- more pages to read by eye; ready on a later message
- images not read: couldn't open the file as a PDF

Reading lines: "Reading your <course without ' - N'> files…", "Reading your class files…", "Reading this assignment's files…". Permission button: "Allow reading Google files"; after click "Thanks. I'll read those files on your next message." or "Okay. I'll keep reading your Google Docs only." On an unexpected failure chatBrain adds `courseworkRead: { error: "couldn't read class files this time" }`.

Text notes inside file text: `[note: N images in this file are not in the text yet]`, `[note: N pages of this file are images and not in the text yet]`, math section heading "Math from the doc's images, in reading order:" with `image N: ...` lines, scanned pages as `[page N of M, read by eye]`.

## Deviations and discretion calls

1. **[Rule 1 - test bug] Fixture leaked a URL into doc text.** In the first GREEN run the privacy test failed because my fake doc text was built from the label, and one label is a URL. The code was right; I changed the fixture so default doc text does not embed the label. This edit to `scripts/test-coursework.js` went into commit 72dea2a (the feat commit), not the RED commit.
2. **Extra test case added in Task 2** (`expand scan export fails`): not in the plan. It covers a doc whose export is turned off, which is common for teacher handouts. Went into 808e039 with the plan's Task 2 files.
3. **Extra behavior beyond the plan (same task, small):** a failed doc export or PDF re-download is remembered for 6 hours (`blockedAt` on the cache entry) with reason "images not read: couldn't open the file as a PDF", so an export-disabled doc is not retried on every question. Expired cache entries are removed when `storage.remove` exists. A leading note is also added to PDFs that still have image-only pages (the plan only asked for docs).
4. **Panel behavior test:** `tracer chatBrain behavior` slices `chatBrain` out of panel.js and runs it with stubs (no coach code reads nothing, keys added, dots restored, failure never throws). Not in the plan, adds coverage for code that cannot be loaded in node.
5. **Outcome vocabulary:** read, read_partly, pending, skipped, failed. A file cut to 5000 chars is `read_partly` with "long file; only the start was sent". An empty doc is `failed` "no text found".
6. **Reasons for scans are approximate:** a doc's page count is unknown until it is exported, so a doc is assumed to take the whole remaining by-eye budget; later PDFs in that question can be told "ready on a later message" even when they end up scanned in the same job. The next question always shows the real state.
7. **Order inside the report:** read/outcome rows for chosen files first (relevance order), then over-limit rows, then skips and listing failures, so the 60-row cap cuts noise before real results.
8. **Reading line when both a class and a focus exist** uses the class wording. Cache expiry 7 days. The permission button is shown once per panel session.
9. **Not behavior-tested:** `parseMobileBasic`'s `images` / `imageAlts` (jsdom is not installed: `node_modules` is a dangling symlink to `~/focus-agent-new/node_modules`). The test checks the source and that the text and paragraphs lines are unchanged.

## Cost note for Ben

A matched-class chat turn can add up to about 60000 chars (roughly 15k tokens) of file text, and up to 10 coach calls per question while by-eye scans run, under the 300-call daily cap.

## Known stubs

None.

## Threat Flags

None beyond the plan's threat model. Credentialed fetches go only to the portal host (from the portal tab) and to docs.google.com / drive.google.com URLs rebuilt from a validated id.

## Out of scope / follow-ups

- Reading Forms, Sheets, Slides, websites, videos and portal-hosted files (D-06).
- Testing two pages per scan image (D-04 note).
- Rebase onto the parent branch's `queryTerms` change in `lib/snapshot.js` before merging (this branch only appends `FA.chatMatchedCourses`).
- Live check by the orchestrator (human-check in the plan): reload the unpacked extension, ask general chat "drill me on precalc", expect the reading line, real problems in the reply, the one permission button, and `scripts/coach-inspect.py` showing non-empty "Coursework file contents", per-file "Coursework file reads" with reasons, no open-work solution sets, and by-eye text on the next message.

## Self-Check: PASSED

- Files exist: lib/coursework.js, scripts/test-coursework.js, and the modified files listed above.
- Commits exist: 02230d9, 72dea2a, 808e039 (ancestors of HEAD).
- `npm test` exit 0 with the sandbox off; all suites seen passing.

## After the executor: live check, fixes and rebase (orchestrator)

Live check ran in the separate test Chrome against a test-only copy of this build (`~/Documents/Focus Agent test attachments-808e039`, test key and the three Google hosts granted in the copy's manifest only).

- **Text path, live:** "pull up my precalc assignments..." sent 20 files in about 7 s, showed "Reading your Advanced Algebra and Pre-Calculus files…", and the coach said plainly that the math images were not readable yet. The "Allow reading Google files" button appeared.
- **Scan path, live:** after the by-eye reads, Assignment 33 reached the coach with its real problems, and the server trace (`coach-inspect.py --limit 100`) shows `Coursework file contents` with "read by eye" pages and the problem text in the chat prompt.
- **Not checked live:** the button's click and Chrome's own permission prompt (needs a person); that is Ben's check.

Fixes found by the live check, each test-first:
- `bfda43c` garbled PDF text layers (the solution-set PDFs map to wrong letters) are read by eye instead of being sent as text; assignment titles lose HTML entities. Cache entry version bumped to 2.
- `7f5a8a3` a number only picks an assignment after a label word or "#" ("I got t <= 2" had pulled in Assignment 2).
- `69ccbcc` after rebasing onto `fix/chat-assignment-history` (5b2ebae): `FA.chatMatchedCourses` uses the renamed `questionTerms` / `courseMatchesTerm`, so a follow-up like "yes" keeps reading the same class. `package.json` keeps both new test scripts.

Full gate after the rebase: `npm test` exit 0 (security 89/89, panel-boundary 38/38, background, docops 14/14, google-auth 59/59, oauth-package 35/35, chat-history, coach-cache, coursework all passed).

Known limits:
- By-eye reads were slow in the test browser: 10 pages took about 4 minutes, almost all of it in the existing page renderer (`FA.pdfPages.render`, 3 to 100 s per file), not the coach calls (4 to 10 s each). Not measured in a real side panel.
- Each question that still has unread pages spends up to 10 coach calls; a whole class is roughly 200 calls once, then cached for 7 days.
- A by-eye read can misread handwriting (one key answer came back as "(-∞,-2]" where the page says "(-∞, 2]").
