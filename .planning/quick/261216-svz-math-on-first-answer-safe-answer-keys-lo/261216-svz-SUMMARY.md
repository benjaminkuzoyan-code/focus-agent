---
quick_id: 261216-svz
status: complete
---

# Summary

- A question that names an assignment (or has one open) waits up to 25 s for its by-eye pages, so the first answer has the math.
- Answer keys read by eye carry a warning: work it out, trust the math over the key.
- PDF pages render while the panel is hidden (`intent: "print"`).
- Clicking "Allow reading Google files" starts the reading at once.
- `npm run check:browser`: real Chrome, fake portal/Google/coach, no logins, about 11 s.

## Verified
- `npm test` exit 0. `npm run check:browser` passed 3 of 3 runs, and failed when each of the three fixes was removed.
- Hosted coach: 7 pages (4 + 3, in parallel) in 7.1 to 7.6 s, 0 errors.
- Chrome's permission prompt appears in a fresh profile (window screenshot).

## Limits
- The handwriting misread itself was not reproduced: clean handwriting read correctly. The fix stops the coach trusting a misread key.
- The server reads pages with its default model (Haiku 4.5); changing that needs a server deploy.
- Not rerun against the real portal: the test Chrome's Blackbaud and Google sessions had expired.
- Planned and executed inline, no planner/executor subagents.
