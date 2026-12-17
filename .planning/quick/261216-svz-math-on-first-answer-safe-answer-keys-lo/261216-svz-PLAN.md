---
quick_id: 261216-svz
title: Math on the first answer, safe answer keys, login-free browser check
branch: feat/chat-attachment-reading
base: 55be038
---

# Plan

Planned and executed inline by the session that took the measurements (no planner/executor subagents).

## Evidence
- Misread answer key, coach asked to check a correct answer: wrong verdict 3 of 5 without a warning, 0 of 5 with it.
- Clean synthetic handwriting: 0 misreads in 8 reads of 12 answers, whole page or halves. Sharper images are not the fix.
- `page.render` in a hidden panel: stuck over 15 s with the default intent, 16 ms with `intent: "print"`.

## Tasks
1. `lib/coursework.js`, `scripts/test-coursework.js` (tests first)
   - Fixed warning at the top of any solution set that has by-eye pages.
   - A question that names an assignment number, or has one open, waits up to 25 s for that assignment's by-eye pages.
   - Pages read up to 4 at a time; 10 per question; no page twice; a failed read stops new reads.
2. `lib/pdftext.js`: render with `intent: "print"`.
3. `sidepanel/panel.js`: after "Allow" is granted, start reading for the last question at once.
4. `scripts/browser-check.mjs`, `npm run check:browser`: real Chrome, fake portal/Google/coach, no logins.

## Done when
- `npm test` and `npm run check:browser` both exit 0.
- No change under `bridge/`, `deploy/`, `manifest.json`; version stays 0.9.0; nothing pushed.
