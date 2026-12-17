---
phase: 261213-tnt
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - scripts/test-chat-history.js
  - lib/snapshot.js
autonomous: true
requirements:
  - QUICK-261213-tnt
user_setup: []

estimate:
  tokens: 45000
  raw_tokens: 45000
  tasks: 2
  confidence: low

must_haves:
  truths:
    - "In general chat, after 'help me prepare for my precalc final' and then follow-ups that don't name the class ('just all the stuff after the last test', 'no not the stats stuff', 'yes', 'na you do it'), every precalc item is still in assignmentHistory (up to the 40-row cap) and the precalc rows come first in assignmentIndex"
    - "Precalc named once, then 6 short follow-ups ('yes', 'ok', 'next', 'sure', 'keep going', 'thanks'): precalc is still the matched class after each one"
    - "A student who switches ('ok now help me with chem') gets Chemistry as the matched class, and short follow-ups after the switch stay on Chemistry (the newest class named wins, not the first)"
    - "If no class was ever named, older messages change nothing: the output equals what the last 3 user messages alone produce (today's behaviour)"
    - "With a focus assignment, behaviour is exactly today's: no walk back through older messages"
    - "Caps (40 history, 150 index, 24 previous, 8 ranked, 1600-char descriptions), row shapes and the privacy allowlist are unchanged; all existing chat-history checks and the full npm test gate still pass"
  artifacts:
    - path: lib/snapshot.js
      provides: "Sticky class matching in FA.chatContextForBrain via small helpers termsOf, userTexts, matchesSomeCourse, questionTerms (replaces queryTerms)"
      contains: "function questionTerms("
    - path: scripts/test-chat-history.js
      provides: "Cases 10-13: the live 5-message conversation, class switch, long gap, no class named + focus guard"
      contains: "11 after switch"
  key_links:
    - from: sidepanel/panel.js
      to: lib/snapshot.js
      via: "chatBrain() passes the full chatHistory (capped at 40 messages, roles 'user' and 'coach') or current.thread as `messages` to FA.chatContextForBrain; the walk-back reads older user messages from that same array"
    - from: lib/snapshot.js
      to: lib/ai.js
      via: "the context returned by FA.chatContextForBrain is sent as payload.context by ClaudeCoach.chat (existing case 8 proves the wire; untouched)"
---

<objective>
Make the coach chat keep the class the student asked about across follow-up messages that don't name it.

Purpose: a live coach trace (2026-12-13 21:14-21:15 PST) showed 35 precalc rows for the first three messages, then only 3 once the last 3 user messages ("no not the stats stuff", "yes", "na you do it") stopped naming precalc. Root cause (verified, do not re-investigate): `queryTerms` in lib/snapshot.js reads only the last 3 user messages, so once they stop naming the class no item is in a matched class and history fills with unrelated work.

Output: failing tests first (commit `test(chat): ...`), then a small sticky-class fix in lib/snapshot.js (commit `fix(chat): ...`). Diff stays inside lib/snapshot.js and scripts/test-chat-history.js, because another session (branch `feat/chat-attachment-reading`) will rebase onto this branch.

Locked fix spec (labelled L1-L5 here for traceability; do not change the design):
- L1: Use the last 3 user messages as today. If NO item's course matches any of those terms, walk back through older user messages, newest first; the first message whose terms match at least one course supplies its course-matching terms, which drive the class match (+100, inMatchedClass). The recent terms still drive title (+20) and description (+2) scoring.
- L2: If the recent 3 messages DO match a class, that class wins (student switched).
- L3: With a focus assignment, behaviour stays as today.
- L4: No class ever named: behaviour unchanged.
- L5: Readable code: small named helpers, short why-comments, no dense one-liners. No changes to caps, row shapes, privacy allowlist, panel.js, ai.js.

Tracer-first note: not applied. This is a single-function fix with no layers to wire, and the user's locked process is test commit first, then fix commit; those two steps are the two tasks. The end-to-end proof is case 10 through FA.chatContextForBrain plus existing case 8 through the real ClaudeCoach.chat.
</objective>

<execution_context>
@~/.claude/gsd-core/workflows/execute-plan.md
@~/.claude/gsd-core/templates/summary.md
</execution_context>

<context>
@.planning/STATE.md
@.claude/CLAUDE.md
@lib/snapshot.js
@scripts/test-chat-history.js

Facts gathered at planning time (HEAD 4e06a0b on branch fix/chat-assignment-history):
- lib/snapshot.js lines 195-230: IGNORED_WORDS, SUBJECT_GROUPS, wordsOf, lettersOnly, queryTerms(messages, focus). Lines 238-241: courseMatchesTerm(courseWords, squashedCourse, term). Lines 279-358: FA.chatContextForBrain; the scoring loop is lines 300-316 and runs every query term against course (+100, inMatchedClass), title (+20) and description (+2).
- sidepanel/panel.js chatBrain() (line 1826) passes the whole chatHistory (capped at 40 messages by `chatHistory.slice(-40)`, line 3891) or current.thread. Real roles are "user" and "coach", so test fixtures must use role "coach" for replies.
- scripts/test-chat-history.js at HEAD prints 55 check lines, all passing (the brief said 72; the real count in this suite is 55). Cases are numbered 1-9; new cases are 10-13. Fixture: 18 precalc items in course "Advanced Algebra and Pre-Calculus - 1" (const PRECALC, array `precalc`), 16 items each in Chemistry Honors, World History, Latin II, English 10: Literature (array `others`), `snapshot`, `ranked` (8 soonest unfinished non-precalc items). Helpers: check, runCase, idsOf.
- Simulated at HEAD with this fixture and the exact 5-message conversation: user messages 1-3 give 18/18 precalc in history with the precalc block first; user messages 4 and 5 give 12/18 and the precalc block is NOT first. index[0] is still precalc by accident (the upcoming precalc items have the latest due dates), so do not use index[0] as the deciding check for case 10; use "every precalc row comes before any other row".
- Every filler message below was checked against courseMatchesTerm for all 5 fixture courses and matches NO class: "just all the stuff after the last test", "no not the stats stuff", "yes", "na you do it", "ok", "next", "sure", "keep going", "thanks", "got it", "can we go over the lab stuff", "what about the essay one", and the coach replies "Here is what I found.", "Want me to make a study plan from these?", "Sounds good, which one first?". Do not invent other fillers without checking: words like "try" (ends "chemistry") or "story" (ends "history") DO match a class.
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Failing tests for the class kept across follow-ups (RED)</name>
  <files>scripts/test-chat-history.js</files>
  <read_first>scripts/test-chat-history.js (fixture, check/runCase harness, cases 1-9), lib/snapshot.js lines 218-241 and 295-316</read_first>
  <behavior>
    - Case 10 (live conversation, L1): the exact 5 user messages from the trace, each followed by a neutral coach reply. After user message 4 and after user message 5: all 18 precalc items in assignmentHistory, and all 18 in assignmentIndex with every precalc row before any non-precalc row. Messages 1-3 get the same two checks as sanity.
    - Case 11 (class switch, L2 + newest-first walk): precalc question, "yes", "ok", then "ok now help me with chem" so the precalc message is outside the 3-message window. Chemistry is the matched block; precalc is not forced in. Then "yes", "next", "sure": Chemistry is still the matched block, not precalc.
    - Case 12 (long gap, L1): precalc named once, then 6 short follow-ups. After every one of them precalc is still whole in history and first in the index.
    - Case 13 (no class named, L4; focus guard, L3): older messages change nothing compared with the last 3 user messages alone; empty or coach-only messages don't throw; with a focus assignment older messages change nothing.
  </behavior>
  <action>
Add cases 10-13 to scripts/test-chat-history.js, after case 9 and before the results are printed, using the existing check/runCase/idsOf harness and the existing fixture (snapshot, ranked, precalc, others, PRECALC). Do not change cases 1-9 or the fixture. Add a small helper, e.g. `conversation(...userTexts)`, that builds a messages array with each user text (role "user") followed by a neutral reply (role "coach", cycling the three verified coach replies listed in context), and a helper `blockFirst(index, course)` that returns true when every row of that course is in the index and every one of them comes before the first row of any other course. Also a helper that keeps only the last 3 user messages of an array, for case 13. Keep helpers short and readable (L5).

Check names MUST start with the prefixes below, so the RED and GREEN gates can find them.

Case 10, prefix "10 msg N:" (N = 1..5). User texts, verbatim including the typo: "hey coach, i have a precalc final coming up can you help me prepare for it by bringing up all my past precalc assignmetns?", "just all the stuff after the last test", "no not the stats stuff", "yes", "na you do it". For each N, call FA.chatContextForBrain(snapshot, { ranked, messages }) with the conversation up to and including user message N, no focus. Two checks per N: "10 msg N: all 18 precalc items in assignmentHistory" and "10 msg N: precalc rows come first in assignmentIndex" (use blockFirst with PRECALC). Pass the failing count or position as the extra text so a RED line explains itself.

Case 11. Conversation A: user texts "pull up all my precalc assignmetns", "yes", "ok", "ok now help me with chem". Checks: "11 switch: Chemistry rows come first in assignmentIndex" (blockFirst with "Chemistry Honors"), "11 switch: all 16 Chemistry items in assignmentHistory", "11 switch: precalc not forced into the matched block" (the first precalc index position is after the last Chemistry index position). Conversation B = A plus user texts "yes", "next", "sure". Check: "11 after switch: Chemistry still comes first, not precalc" (blockFirst with "Chemistry Honors"). Do not assert precalc is absent from assignmentHistory; it can legitimately arrive through the past-items or fill steps.

Case 12, prefix "12 follow-ups:". User texts "pull up all my precalc assignmetns", then "yes", "ok", "next", "sure", "keep going", "thanks". For each of the 6 follow-up points (conversation up to and including that follow-up), compute the context. Two aggregated checks: "12 follow-ups: all 18 precalc items in history after every follow-up" and "12 follow-ups: precalc rows first after every follow-up"; put the failing follow-up numbers in the extra text.

Case 13, prefix "13". Conversation: user texts "can we go over the lab stuff", "what about the essay one", "yes", "ok", "next" (the older two hit item titles but no class, so an implementation that wrongly merges older non-class words into the query changes the output). Check "13 no class: older messages change nothing" by comparing JSON.stringify of assignmentIndex and of assignmentHistory between the full conversation and the last-3-user-messages version (compare only those two fields; `now` differs by milliseconds). Check "13 no class: empty and coach-only messages don't throw and fill history to the cap" with messages [] and with a coach-only array; history length equals Math.min(HISTORY_CAP, total). Check "13 focus: with a focus assignment, older messages change nothing" with user texts "help me with chem", "yes", "ok", "next" and focus: precalc[8], comparing full vs last-3 in the same way.

Update the header comment's "Covers:" line to mention class matching that sticks across follow-ups.

Run the suite and confirm RED: it must exit non-zero, and the only failing lines are case 10 messages 4 and 5, "11 after switch" and case 12. Cases 1-9, "10 msg 1-3", "11 switch" and all of case 13 pass at HEAD on purpose: they are guards against an over-sticky fix. No line may contain "threw" (a throw means a test bug, not RED). If any check fails for another reason, fix the test, not lib/snapshot.js.

Commit only scripts/test-chat-history.js: `test(chat): add failing tests for the class kept across follow-ups`, message ending with the trailer line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>` (the brief's exact trailer, matching the previous commits on this branch). Do not push.
  </action>
  <verify>
    <automated>node scripts/test-chat-history.js > /dev/null; test $? -eq 1 && echo RED-OK</automated>
    <automated>out=$(node scripts/test-chat-history.js); grep -c '^✗' <<<"$out" # [HEAD=0 EXPECT>=5]</automated>
    <automated>out=$(node scripts/test-chat-history.js); grep '^✗' <<<"$out" | grep -vcE '^✗ (10 msg [45]:|11 after switch:|12 follow-ups:)' # [HEAD=0 EXPECT==0 GUARD MUTATION: any failing line outside cases 10 msg 4-5, 11 after switch, 12 (e.g. a broken case 13 comparison) makes this 1+]</automated>
    <automated>out=$(node scripts/test-chat-history.js); grep -c 'threw' <<<"$out" # [HEAD=0 EXPECT==0 GUARD MUTATION: a new case calling an undefined helper prints a "threw" line]</automated>
    <automated>git diff --name-only 4e06a0b HEAD -- . ':(exclude).planning' # expect exactly scripts/test-chat-history.js</automated>
  </verify>
  <done>Cases 10-13 exist. The suite fails only on case 10 messages 4 and 5, "11 after switch" and case 12; all 55 existing checks and the guard checks pass; no "threw" lines. The test commit is on fix/chat-assignment-history and touches only scripts/test-chat-history.js.</done>
</task>

<task type="auto">
  <name>Task 2: Sticky class matching in FA.chatContextForBrain (GREEN)</name>
  <files>lib/snapshot.js</files>
  <read_first>lib/snapshot.js lines 180-241 (constants, IGNORED_WORDS, SUBJECT_GROUPS, wordsOf, lettersOnly, queryTerms, courseMatchesTerm) and 279-358 (FA.chatContextForBrain)</read_first>
  <action>
Replace `queryTerms` with four small named helpers placed where queryTerms is now, each with a one-line JSDoc in the file's existing style and short why-comments (L5). No dense one-liners or chained ternaries.

1. `termsOf(text)`: the word logic lifted out of queryTerms unchanged. wordsOf, keep words longer than 2 letters that are not in IGNORED_WORDS, collect into a Set, then the SUBJECT_GROUPS expansion. Returns the Set.
2. `userTexts(messages)`: the text of each message whose role is "user", in order. Guard against a non-array the way the current call site does.
3. `matchesSomeCourse(term, courses)`: true when courseMatchesTerm is true for any entry of `courses`, a list of { words, squashed } built once per call (see step 5). Reuse courseMatchesTerm; do not change it.
4. `questionTerms(messages, focus, courses)`: returns { textTerms, classTerms }.
   - textTerms = termsOf of the last 3 user texts joined with the focus course, exactly as queryTerms does today (keep the slice(-3) window).
   - If there is a focus assignment, or any textTerm matches a course, return textTerms for both (L2, L3: the recent class wins; focus behaviour unchanged). Why-comment: the focus course is already a term, and a newly named class must switch the match ("ok now chem").
   - Otherwise walk back through the older user texts (those before the last 3), newest first. For each, take termsOf(that text) and keep only the terms that match a course. The first message with at least one such term supplies classTerms as a Set of those terms; return { textTerms, classTerms } (L1). Why-comment: follow-ups like "yes" don't name the class, so keep the class the student last named, otherwise its history drops out (live trace 2026-12-13: 35 precalc rows fell to 3).
   - If nothing older matches, return textTerms for both (L4: no class ever named, unchanged).

5. In FA.chatContextForBrain: after `all` is built, build `courses` once from the distinct a.course values in `all`, each as { words: wordsOf(course), squashed: lettersOnly(course) }. Replace the queryTerms call with questionTerms(messages-or-empty-array, focus, courses). In the scoring map, split the single loop into two: for each term of classTerms, a course match adds 100 and sets inMatchedClass; for each term of textTerms, a title match adds 20 and a description match adds 2. When classTerms and textTerms are the same Set (every non-fallback case) the scores are identical to today, which is what keeps cases 1-9 and case 13 green. Update the comment above the scoring map to say class matching uses the sticky class terms.

Do not touch the caps, indexRow/historyRow, the history selection order, the index ordering, snapshotForBrain, or any file other than lib/snapshot.js (L5; keeps the rebase for feat/chat-attachment-reading clean). Do not bump the version.

Run node scripts/test-chat-history.js until it prints ALL PASSED, then run the full gate npm test and keep the real output tail for the summary. If anything fails, fix lib/snapshot.js, not the tests (unless a test has a genuine bug; then say so explicitly in the summary).

Commit only lib/snapshot.js: `fix(chat): keep the asked-about class across follow-up messages`, message ending with the trailer line `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Do not push.
  </action>
  <verify>
    <automated>out=$(node scripts/test-chat-history.js) && tail -n 1 <<<"$out" # expect ALL PASSED; exits non-zero if any check fails</automated>
    <automated>out=$(npm test 2>&1); status=$?; tail -n 25 <<<"$out"; test $status -eq 0 # paste this real tail in the summary</automated>
    <automated>grep -c "queryTerms" lib/snapshot.js # [HEAD=2 EXPECT==0]</automated>
    <automated>grep -cE "function (termsOf|userTexts|matchesSomeCourse|questionTerms)\(" lib/snapshot.js # [HEAD=0 EXPECT>=4]</automated>
    <automated>grep -c "slice(-3)" lib/snapshot.js # [HEAD=1 EXPECT>=1 GUARD MUTATION: widening the recent window to slice(-6) drops this to 0]</automated>
    <automated>grep -cE "HISTORY_CAP *= *40;|INDEX_CAP *= *150;|PREVIOUS_CAP *= *24;|RANKED_KEPT *= *8;|DESCRIPTION_CAP *= *1600;" lib/snapshot.js # [HEAD=5 EXPECT>=5 GUARD MUTATION: changing any cap, e.g. raising HISTORY_CAP to 50, drops this to 4]</automated>
    <automated>git diff --name-only 4e06a0b HEAD -- . ':(exclude).planning' # expect exactly lib/snapshot.js and scripts/test-chat-history.js</automated>
  </verify>
  <done>test-chat-history.js prints ALL PASSED (55 existing checks plus cases 10-13). npm test exits 0, with its real tail kept for the summary. queryTerms is gone and the four helpers exist; the 3-message window and every cap are unchanged. Two commits on fix/chat-assignment-history (test, then fix), nothing pushed, and the diff from 4e06a0b outside .planning is exactly the two files.</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| student chat text -> term matching | Untrusted free text picks which assignment rows go into the coach payload |
| extension -> coach server | FA.chatContextForBrain output leaves the device as payload.context |

## STRIDE Threat Register

| Threat ID | Category | Component | Severity | Disposition | Mitigation Plan |
|-----------|----------|-----------|----------|-------------|-----------------|
| T-261213-tnt-01 | I (Information disclosure) | FA.chatContextForBrain row selection | low | mitigate | Sticky matching only changes WHICH of the student's own rows are picked, never what a row contains: indexRow/historyRow and the caps are untouched (Task 2 forbids edits there), and existing case 3 privacy checks (no raw/links/url keys, no names/emails/feed link, allowlisted keys) must stay green in both gates |
| T-261213-tnt-02 | D (Denial of service) | questionTerms walk-back | low | accept | The walk is bounded: panel chatHistory is capped at 40 messages (sidepanel/panel.js line 3891), and each step is a word split plus a few course comparisons |
| T-261213-tnt-SC | Tampering | npm/pip/cargo installs | low | accept | No package installs in this plan; no new dependencies |
</threat_model>

<verification>
- node scripts/test-chat-history.js prints ALL PASSED, including cases 10-13.
- npm test (security_tests.py, panel boundary, background, docops, google auth, oauth package, chat history) exits 0; real output tail pasted in the summary.
- git log shows `test(chat): ...` then `fix(chat): ...` on fix/chat-assignment-history, each ending with the Fable 5.2 trailer, nothing pushed.
- git diff --name-only 4e06a0b HEAD outside .planning lists only lib/snapshot.js and scripts/test-chat-history.js (no bridge/, deploy/, manifest.json, sidepanel/, lib/ai.js, adapters/).
</verification>

<success_criteria>
- At user messages 4 and 5 of the traced conversation, all 18 fixture precalc items are in assignmentHistory and come first in assignmentIndex (was 12/18, not first).
- A class switch moves the match to the new class, and follow-ups after the switch stay on it.
- No class named, or a focus assignment: output identical to today's.
- Full gate green; diff confined to the two files.
</success_criteria>

<output>
Create `.planning/quick/261213-tnt-chat-keeps-the-asked-about-class-across-/261213-tnt-SUMMARY.md` when done
</output>
