---
gsd_state_version: "1.0"
milestone: v0.8.21
current_phase: 1
current_phase_name: Stable Extension ID + OAuth Hardening
status: paused
stopped_at: User paused at 01-04 Task 2 — owner OAuth acceptance pending
last_updated: "2026-12-17T04:57:32.182Z"
last_activity: 2026-12-14
last_activity_desc: Implementation, review and both release packages verified; owner OAuth acceptance pending
state_head: 92c21bb7b35f770a275d55fd02312821fcf63b7d
progress:
  total_phases: 6
  completed_phases: 0
  total_plans: 4
  completed_plans: 3
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-09-17)

**Core value:** One tap (Smart Start) gets a student from "can't start" to "working, with structure they can't talk their way out of, and a tutor beside them that never ghostwrites."
**Current focus:** Phase 1 — Stable Extension ID + OAuth Hardening

## Current Position

Phase: 1 (Stable Extension ID + OAuth Hardening) — AWAITING LIVE ACCEPTANCE
Next up after Phase 1: Phase 1.5 (Fly.io Coach Hosting + Pilot Smoke Test) — roadmapped, not yet discussed/planned
Plan: 4 of 4
Status: Paused by user; 3/4 plans complete; 01-04 Task 2 awaits owner evidence
Last activity: 2026-12-16 - Completed quick task 261216-svz: Math on the first answer, safe answer keys, login-free browser check

Phase 1 progress: 3/4 plans complete; final plan 1/2 tasks complete. Milestone phases complete: 0/6.

## Resuming This Project (you're new to GSD — read this first)

This project uses **GSD** (a structured planning/build workflow: discuss → plan → execute → verify, per phase). You paused mid-flow, so here's how to pick it back up correctly instead of guessing at slash commands:

1. **Start with `/gsd-progress`** (or just `/gsd-next`) — either one reads this file plus ROADMAP.md and tells you exactly where things stand and what command to run next. Don't manually re-run `/gsd-new-project` — the project already exists.
2. **Resume 01-04 Task 2 using `docs/OAUTH-RUNBOOK.md`.** Code review is clean, the main chain passed 252 checks, OAuth panel 22/22 and toolbar 13/13 passed, and both archives passed extraction validation. The seven original full-panel smoke failures remain. Observe Chrome ID/redirect, confirm both Google clients, and record permitted-account connection/recovery. Return public replacement client IDs or sanitized results here; the executor handles source changes and rebuilds. Do not rerun plan-phase or mark AUTH complete from mocks.
3. **After Phase 1 ships, do `/gsd-discuss-phase 1.5`** to capture context for the Fly.io hosting phase (its ROADMAP.md entry has the architecture already decided, but discuss-phase will ask a few implementation questions before planning), then `/gsd-plan-phase 1.5`.
4. **Stay pilot-focused.** Phases 2 (Canvas/Classroom), 3 (cadence/coach UI), 4 (Aeries), and 5 (full QA/accessibility) are real and still in ROADMAP.md, but they're marked ⏸ DEFERRED on purpose. Don't let a GSD auto-advance chain (`--auto`/`--chain`) run past Phase 1.5 into Phase 2 without deciding that's actually what you want next — check in on priority before continuing past the pilot-critical work.
5. If you're ever unsure what to run, `/gsd-help` lists commands, and `/gsd-progress` is always safe to run as a status check — it doesn't change anything.

## Performance Metrics

**Velocity:**

- Total plans completed: 3
- Average duration: - min
- Total execution time: 0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| - | - | - | - |

**Recent Trend:**

- Last 5 plans: -
- Trend: -

*Updated after each plan completion*
**Per-Plan Metrics:**

| Plan | Duration | Tasks | Files |
|------|----------|-------|-------|
| Phase 01 P01 | 12min | 2 tasks | 5 files |
| Phase 01 P02 | 8min | 2 tasks | 4 files |
| Phase 01 P03 | 8min | 2 tasks | 4 files |

## Accumulated Context

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- **2026-09-17 reprioritization:** milestone goal narrowed to "get pilot friends actually testing it," Blackbaud-only. Phase 1.5 inserted (Mac Mini + Cloudflare Tunnel + real API key + a live core-loop smoke test); Phases 2, 3, 4, 5 marked deferred (not cancelled) in ROADMAP.md. REQUIREMENTS.md v1 trimmed to AUTH-01/02/03 + INFRA-01/02 + PILOT-01; the rest moved to v2 with their original phase assignment preserved for later.
- **2026-09-17:** confirmed (not hypothetical) that Google OAuth is broken for any friend's own install today — Chrome assigns a different extension ID per install path, and both registered OAuth clients (Chrome-Extension type + Web-application type) are pinned to Ben's current dev ID. This is why AUTH-02 (manifest `key`) is now pilot-blocking, not just roadmapped.
- **2026-09-24:** user selected Fly.io for pilot coach hosting, superseding the September 17 Mac mini + Cloudflare Tunnel decision. Reuse `deploy/` scaffolding; all other pilot priorities stay unchanged.
- **2026-09-17:** two bugs found by code review during Phase 1 planning, deferred (not fixed) per Ben's choice — see PROJECT.md Context "Known issues": (1) 📸 button text-overflow when no assignment is open, (2) 🖍 highlighter's ≡ summarize ignores the graded-annotation rule (this is COACH-02).
- Roadmap (original, still governs Phases 2-5 order when resumed): OAuth stability first (blocks all other Google-dependent work), then Canvas/Classroom read access, then cadence/coach/finish-moment UI (decoupled, sequenced by priority), then Aeries adapter (depends on Phase 2's adapters existing for fixture coverage), then the rest of real-device QA (gated last).
- Roadmap: No phase schedules blocking-tier distraction handling (ENGAGE-01) — explicitly gated on Ben's undecided conversation with his dad, deferred to v2 per REQUIREMENTS.md.
- [Phase 1]: Permanent public manifest key derives extension ID hamjokekeddfckjjfmciillddifhdeda; do not rotate the ignored local signing key.
- [Phase 1]: Selected web account intent survives token invalidation; global AUTH acceptance remains pending real Google verification in 01-04.
- [Phase 1]: Pin package identity to hamjokekeddfckjjfmciillddifhdeda and validate both OAuth clients against source; live acceptance remains pending in 01-04.

### Pending Todos

- Configure the Fly.io app and verify HTTPS reachability (Phase 1.5, not yet planned).
- Configure the real Anthropic API key and per-friend access codes as Fly.io secrets (Phase 1.5).
- Decide the Fly.io always-on/auto-stop policy and daily-cap persistence across restarts before Phase 1.5 ships (INFRA-02).

### Blockers/Concerns

- Phase 1 (OAuth) is the current blocker for anything Google-dependent, including parts of Phase 1.5 if friends need Google-connected features during the smoke test (PILOT-01 itself doesn't require Google, so it can proceed in parallel/after).
- Phase 2 (Classroom, deferred): under-18 blocking UX and per-school admin allow-listing turnaround is unverified — budget lead time before the first real Classroom friend test, when that wave resumes (research flag, MEDIUM confidence).
- Phase 4 (Aeries, deferred): no existing DevTools session or fixture yet; genuinely under-documented (no public API docs, multi-tenant district variation) — treat as a live reconnaissance task during planning, not a known quantity, when that wave resumes.
- Phase 1.5 (coach server hardening): the daily-call-cap in-memory-vs-persisted decision is explicitly unresolved and must be made deliberately during planning, not defaulted by inertia.
- Unconfirmed bug (needs live testing, not yet reproduced): the crayon toolbar may not auto-appear on the very first visit to a newly-permitted site opened by Smart Start — see PROJECT.md Context "Known issues," BUG-03 in REQUIREMENTS.md.

### Quick Tasks Completed

| # | Description | Date | Commit | Directory |
|---|-------------|------|--------|-----------|
| 261213-s45 | Coach chat sends a class's full assignment history (panel-only fix for the precalc review failure) | 2026-12-13 | eeec254 | [261213-s45-coach-chat-can-review-a-class-s-full-ass](./quick/261213-s45-coach-chat-can-review-a-class-s-full-ass/) |
| 261213-tnt | Chat keeps the asked-about class across follow-ups; class nicknames match by prefix only | 2026-12-13 | 62070ee | [261213-tnt-chat-keeps-the-asked-about-class-across-](./quick/261213-tnt-chat-keeps-the-asked-about-class-across-/) |
| 261213-uu1 | Cache identical pick and autopsy coach calls (cost control) | 2026-12-13 | 2513825 | [261213-uu1-stop-repeat-pick-and-autopsy-coach-calls](./quick/261213-uu1-stop-repeat-pick-and-autopsy-coach-calls/) |
| 261213-uv5 | Record the 2026-12-13 OAuth redirect fix in the runbook and fix the stale redirect comment | 2026-12-13 | cb6a6cc | [261213-uv5-record-the-2026-12-13-oauth-redirect-fix](./quick/261213-uv5-record-the-2026-12-13-oauth-redirect-fix/) |
| 261213-u6g | Coach chat reads a class's attached files (Google Docs, Drive PDFs, by-eye scans) and sends them to the coach | 2026-12-13 | 69ccbcc | [261213-u6g-coach-chat-reads-attached-coursework-fil](./quick/261213-u6g-coach-chat-reads-attached-coursework-fil/) |
| 261214-c03 | Website slice 1 for 0.9.0: Home + Study guide (make/save/read) in Soft Glass look, opened from the sidebar settings | 2026-12-14 | d96d27b | [261214-c03-website-shell-with-home-study-guide-and-](./quick/261214-c03-website-shell-with-home-study-guide-and-/) |
| 261214-c1o | typed practice test and quiz me requests open the real study tools, and both chips show on every assignment | 2026-12-14 | 62aa0d7 | [261214-c1o-typed-practice-test-and-quiz-me-requests](./quick/261214-c1o-typed-practice-test-and-quiz-me-requests/) |
| 261214-ck8 | only call work missing, late or overdue when Blackbaud flags it | 2026-12-14 | 89602ef | [261214-ck8-only-call-work-missing-late-or-overdue-w](./quick/261214-ck8-only-call-work-missing-late-or-overdue-w/) |
| 261214-ggg | Fix friends-build boot crash in the 0.9.0 side panel | 2026-12-14 | e76a89f | [261214-ggg-fix-friends-build-boot-crash-in-the-0-9-](./quick/261214-ggg-fix-friends-build-boot-crash-in-the-0-9-/) |
| 261214-gp2 | Get UI smoke tests green and into the npm test gate (paper-mode clock fix) | 2026-12-14 | bf5c03e | [261214-gp2-get-ui-smoke-tests-green-and-into-the-np](./quick/261214-gp2-get-ui-smoke-tests-green-and-into-the-np/) |
| 261214-h15 | Gate writing-voice upload and use to the current dev role | 2026-12-14 | ccda828 | [261214-h15-gate-writing-voice-upload-and-use-to-the](./quick/261214-h15-gate-writing-voice-upload-and-use-to-the/) |
| 261214-uyp | Run autopsy only when Your patterns is open | 2026-12-14 | 42eb797 | [261214-uyp-run-autopsy-only-when-your-patterns-is-o](./quick/261214-uyp-run-autopsy-only-when-your-patterns-is-o/) |
| 261214-v9z | Address Codex review: bind voice auth to request config, stale autopsy, voice copy, isolated test ZIP | 2026-12-14 | 553f12a | [261214-v9z-address-codex-review-bind-voice-auth-to-](./quick/261214-v9z-address-codex-review-bind-voice-auth-to-/) |
| 261216-svz | Math on the first answer, safe answer keys, login-free browser check | 2026-12-16 | 92c21bb | [261216-svz-math-on-first-answer-safe-answer-keys-lo](./quick/261216-svz-math-on-first-answer-safe-answer-keys-lo/) |

## Deferred Items

Items acknowledged and deferred at milestone close, most recent first:

| Category | Item | Status | Deferred At | Milestone |
|----------|------|--------|-------------|-----------|
| *(none)* | | | | |

## Session Continuity

Last session: 2026-09-25T00:01:25.005150+00:00
Stopped at: 01-04 Task 2 — blocking owner/live acceptance; all local implementation/readiness work complete
Resume file: .planning/phases/01-stable-extension-id-oauth-hardening/.continue-here.md
Next action: Run $gsd-resume-work, then follow docs/OAUTH-RUNBOOK.md and return live outcomes/public client IDs in this task; resume 01-04 Task 2. Do not advance phases until acceptance and security entries T-01-12/15/17 are verified.
