/**
 * scripts/test-missing-flags.js - Focus Agent says missing/late/overdue only
 * when Blackbaud flags it. Plain node, no dependencies.
 * Run: node scripts/test-missing-flags.js
 *
 * Why this exists: the gradebook `*Total` fields are class-wide counts that
 * repeat on every row, so one missing item made every row "missing" and the
 * coach told a student he had 20 missing and 7 overdue. The real per-row
 * teacher flags live only in AdditionalInfo.
 *
 * Covers: per-row gradebook flags (real fetchGrades, stubbed portal), the
 * coach's Risks, chat statuses, the coach payload, rule reasons and panic
 * notes, the guard on brain-written text, the portal overlay badge, and that
 * past-due work still ranks first. Every fixture value is synthetic: this
 * repo is public.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");

globalThis.FA = {};
globalThis.location = { hostname: "synthetic.myschoolapp.com" };
globalThis.chrome = {
  storage: {
    local: {
      get: async () => ({ settings: { bridgeUrl: "https://coach.example.test", bridgeToken: "test-code" } }),
    },
  },
};

/* ---------------------------- fixtures ---------------------------- */

const USER_ID = 900001;
const ENGLISH = { sectionId: 900101, course: "English 10: Literature", markingPeriodId: 900200 };
const CHEM = { sectionId: 900102, course: "Chemistry Honors", markingPeriodId: 900200 };

const dayMs = 86400000;
const dueIso = (days) => new Date(Date.now() + days * dayMs).toISOString();

// One gradebook row the way the portal returns it. The *Total fields are
// class-wide, so every row of a class carries the same four numbers.
function gradeRow(n, totals, over = {}) {
  return {
    AssignmentId: 900300 + n,
    AssignmentShortDescription: `Reading response ${n}`,
    AssignmentType: "Homework",
    Points: "10",
    MaxPoints: 10,
    AssignmentPercentage: 100,
    Letter: "A",
    Weight: 1,
    DateDue: dueIso(-n),
    SectionGrade: 92,
    MissingTotal: totals.missing,
    LateTotal: totals.late,
    IncompleteTotal: totals.incomplete,
    ExemptTotal: totals.exempt,
    AdditionalInfo: "",
    ...over,
  };
}

const ENGLISH_TOTALS = { missing: 1, late: 2, incomplete: 1, exempt: 0 };
const englishRows = [];
for (let n = 1; n <= 20; n++) englishRows.push(gradeRow(n, ENGLISH_TOTALS));
const infoByRow = {
  A: "Incomplete<br>Late<br>Missing<div>Synthetic teacher note</div>",
  B: "Late",
  C: "Tardy Assigned<br>Tardy Due",
  D: "Personal Assigned<br>Personal Due",
  E: "<div>Late start allowed</div>",
  F: "",
  G: null,
  H: 7, // not a string
};
const rowOf = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6, H: 7 };
for (const [name, info] of Object.entries(infoByRow)) englishRows[rowOf[name]].AdditionalInfo = info;

const chemTotals = { missing: 0, late: 1, incomplete: 0, exempt: 1 };
const chemRows = [
  gradeRow(31, chemTotals, { AdditionalInfo: "Exempt" }),
  gradeRow(32, chemTotals, { AdditionalInfo: "late" }), // case-insensitive
  gradeRow(33, chemTotals, { AdditionalInfo: "Late&nbsp;" }), // entity space around a token
  gradeRow(34, chemTotals),
];

const rowsBySection = { [ENGLISH.sectionId]: englishRows, [CHEM.sectionId]: chemRows };

/* ------------------------- portal + bridge stubs ------------------------- */

const bridgeBodies = [];
let bridgeResult = () => ({ reply: "ok" });

globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url), "https://synthetic.myschoolapp.com");
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  if (u.pathname === "/coach") {
    const body = JSON.parse(init.body);
    bridgeBodies.push(body);
    return { json: async () => ({ ok: true, result: bridgeResult(body) }) };
  }
  if (u.pathname === "/api/webapp/context") return json({ UserInfo: { UserId: USER_ID } });
  if (/schoolyearsget/i.test(u.pathname)) return json([{ Current: true, Label: "2026 - 2027", YearStart: "8/1/2026" }]);
  if (/GradeBookPerformanceAssignmentStudentList/i.test(u.pathname)) {
    return json(rowsBySection[u.searchParams.get("sectionId")] || []);
  }
  return { ok: false, status: 404, json: async () => ({}) };
};

for (const file of [["adapters", "schema.js"], ["adapters", "blackbaud.js"], ["lib", "priority.js"], ["lib", "snapshot.js"], ["lib", "ai.js"]]) {
  require(path.join(root, ...file));
}

/* ----------------------------- harness ---------------------------- */

const results = [];
let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed += 1;
  results.push(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
};
// A thrown error becomes one ✗ line, so RED output stays readable.
async function runCase(name, fn) {
  try {
    await fn();
  } catch (e) {
    failed += 1;
    results.push(`✗ ${name} — threw: ${e.message}`);
  }
}

const count = (rows, key) => rows.filter((r) => r.flags[key]).length;
const flagsOf = (rows, i) => Object.values(rows[i].flags).filter(Boolean).length;

(async () => {
  const bb = FA.adapters.blackbaud;
  const englishGrades = await bb.fetchGrades(ENGLISH);
  const chemGrades = await bb.fetchGrades(CHEM);

  /* Case 1: gradebook flags come from each row's own AdditionalInfo. */
  await runCase("case 1", () => {
    check("1: 20 English rows came back", englishGrades.length === 20, String(englishGrades.length));
    check("1: English has exactly 1 missing (not 20)", count(englishGrades, "missing") === 1, String(count(englishGrades, "missing")));
    check("1: English has exactly 2 late (not 20)", count(englishGrades, "late") === 2, String(count(englishGrades, "late")));
    check("1: English has exactly 1 incomplete", count(englishGrades, "incomplete") === 1, String(count(englishGrades, "incomplete")));
    check("1: English has 0 exempt", count(englishGrades, "exempt") === 0);
    const a = englishGrades[rowOf.A].flags;
    check("1: row A (Incomplete/Late/Missing + note) flags those three", a.missing && a.late && a.incomplete && !a.exempt, JSON.stringify(a));
    check("1: row B (Late) is late only", englishGrades[rowOf.B].flags.late && flagsOf(englishGrades, rowOf.B) === 1);
    for (const name of ["C", "D", "E", "F", "G", "H"]) {
      check(`1: row ${name} (${JSON.stringify(infoByRow[name])}) sets no flag`, flagsOf(englishGrades, rowOf[name]) === 0, JSON.stringify(englishGrades[rowOf[name]].flags));
    }
    check("1: every other English row has no flags", englishGrades.slice(8).every((r) => Object.values(r.flags).every((v) => v === false)));
    check("1: Chemistry has exactly 1 exempt", count(chemGrades, "exempt") === 1, String(count(chemGrades, "exempt")));
    check("1: 'late' and 'Late&nbsp;' count as late, case-insensitively", count(chemGrades, "late") === 2, String(count(chemGrades, "late")));
    check("1: Chemistry has 0 missing", count(chemGrades, "missing") === 0);
  });

  /* ---- A snapshot built from those rows, plus assignments in each state. ---- */

  let uid = 0;
  // Shaped like a normalized Blackbaud assignment.
  function item({ title, course = ENGLISH.course, days, missing = false, late = false, finished = false, status = -1, type = "homework" }) {
    uid += 1;
    return {
      id: `a${uid}`, title, course, type, dueDate: dueIso(days),
      description: "", finished, status, missing, late, hasAttachments: false, sectionId: ENGLISH.sectionId,
    };
  }
  const pastDue2 = item({ title: "Reading response 41", days: -2 });
  const pastDue10 = item({ title: "Reading response 42", days: -10 });
  const flaggedMissing = item({ title: "Reading response 43", days: -3, missing: true });
  const dueTomorrow = item({ title: "Reading response 44", days: 1 });
  const assignments = [pastDue2, pastDue10, flaggedMissing, dueTomorrow];

  function makeSnapshot(items) {
    return {
      builtAt: new Date().toISOString(),
      source: "blackbaud",
      student: { name: "", school: "", schoolYear: "2026 - 2027" },
      classes: [
        { sectionId: ENGLISH.sectionId, course: ENGLISH.course, academic: true, grade: 92 },
        { sectionId: CHEM.sectionId, course: CHEM.course, academic: true, grade: 95 },
      ],
      assignments: items,
      finished: [],
      grades: { [ENGLISH.sectionId]: englishGrades, [CHEM.sectionId]: chemGrades },
      topics: {},
      schedule: [],
      icalLink: "",
      errors: [],
    };
  }
  const snapshot = makeSnapshot(assignments);

  /* Case 2: risks come from Blackbaud's own flags only. */
  await runCase("case 2", () => {
    const risks = FA.riskReport(snapshot);
    const english = risks.filter((r) => r.course === ENGLISH.course);
    check("2: English says '1 missing'", english.some((r) => r.kind === "missing" && r.detail === "1 missing"), JSON.stringify(english));
    check("2: English says '2 late'", english.some((r) => r.kind === "late" && r.detail === "2 late"));
    check("2: nobody says 20 missing", !risks.some((r) => /^(20|21) /.test(r.detail)));
    check("2: 2 days past due, not flagged, adds no risk", !risks.some((r) => r.detail === pastDue2.title));
    check("2: 10 days past due, not flagged, adds no risk", !risks.some((r) => r.detail === pastDue10.title));
    const flagged = risks.filter((r) => r.detail === flaggedMissing.title);
    check("2: a missing assignment adds exactly one 'missing' risk", flagged.length === 1 && flagged[0].kind === "missing", JSON.stringify(flagged));
    const kinds = new Set(risks.map((r) => r.kind));
    check("2: only grade / missing / late kinds exist", [...kinds].every((k) => ["grade", "missing", "late"].includes(k)), [...kinds].join(","));
  });

  /* Case 3: the same risks reach the wire. */
  await runCase("case 3", async () => {
    const ctx = FA.chatContextForBrain(snapshot, { assignments, ranked: [], messages: [{ role: "user", text: "what is overdue?" }] });
    bridgeBodies.length = 0;
    await new FA.ClaudeCoach().chat([{ role: "user", text: "what is overdue?" }], { ranked: [], brain: ctx });
    const sent = bridgeBodies.find((b) => b.method === "chat")?.payload?.context;
    const risks = sent?.risks || [];
    check("3: the chat POST carries risks", risks.length > 0);
    check("3: wire risks are only grade / missing / late", risks.every((r) => ["grade", "missing", "late"].includes(r.kind)), JSON.stringify(risks.map((r) => r.kind)));
    check("3: wire says English 1 missing, 2 late", risks.some((r) => r.detail === "1 missing") && risks.some((r) => r.detail === "2 late"));
    check("3: wire has no 'overdue' risk", !JSON.stringify(risks).includes("overdue"));
  });

  /* ---- Task 2: statuses, payload and wording follow Blackbaud's flags only. ---- */

  const FLAG_WORDS = /\b(missing|overdue|late)\b/i;
  const NEUTRAL_WORDS = (text) => !FLAG_WORDS.test(text);
  const lastPick = () => [...bridgeBodies].reverse().find((b) => b.method === "pick");

  /* Case 4: chat statuses. */
  await runCase("case 4", () => {
    const pd2 = item({ title: "Reading response 51", days: -2 });
    const pd10 = item({ title: "Reading response 52", days: -10 });
    const miss = item({ title: "Reading response 53", days: -3, missing: true });
    const graded = item({ title: "Reading response 54", days: -4, finished: true, status: 4 });
    const completed = item({ title: "Reading response 55", days: -4, finished: true, status: 1 });
    const doneHere = item({ title: "Reading response 56", days: -4 });
    const tomorrow = item({ title: "Reading response 57", days: 1 });
    const noDate = { ...item({ title: "Reading response 58", days: 1 }), dueDate: "" };
    const badDate = { ...item({ title: "Reading response 59", days: 1 }), dueDate: "not a date" };
    const all = [pd2, pd10, miss, graded, completed, doneHere, tomorrow, noDate, badDate];
    const ctx = FA.chatContextForBrain(makeSnapshot(all), { assignments: all, meta: { [doneHere.id]: { done: true } } });
    const statusOf = (a) => ctx.assignmentIndex.find((r) => r.id === a.id)?.status;
    check("4: 2 days past due, unflagged -> past_due_unconfirmed", statusOf(pd2) === "past_due_unconfirmed", statusOf(pd2));
    check("4: 10 days past due, unflagged -> past_due_unconfirmed", statusOf(pd10) === "past_due_unconfirmed", statusOf(pd10));
    check("4: missing stays missing", statusOf(miss) === "missing", statusOf(miss));
    check("4: graded stays graded", statusOf(graded) === "graded", statusOf(graded));
    check("4: completed stays completed", statusOf(completed) === "completed", statusOf(completed));
    check("4: done here stays done_here", statusOf(doneHere) === "done_here", statusOf(doneHere));
    check("4: due tomorrow -> pending", statusOf(tomorrow) === "pending", statusOf(tomorrow));
    check("4: no due date -> pending", statusOf(noDate) === "pending", statusOf(noDate));
    check("4: unparsable due date -> pending", statusOf(badDate) === "pending", statusOf(badDate));
  });

  /* Case 5: the pick payload carries no `overdue` key. */
  await runCase("case 5", async () => {
    const a = item({ title: "Reading response 61", days: -2 });
    const b = item({ title: "Reading response 62", days: 1 });
    const m = item({ title: "Reading response 63", days: -3, missing: true });
    const ranked = FA.rankAssignments([a, b, m], {}, []);
    bridgeBodies.length = 0;
    bridgeResult = () => ({ id: ranked[0].id, reason: "Start here" });
    await new FA.ClaudeCoach().pick(ranked);
    const sent = lastPick()?.payload?.assignments || [];
    check("5: pick payload has all 3 assignments", sent.length === 3, String(sent.length));
    check("5: no assignment has an overdue key", sent.every((x) => !("overdue" in x)), JSON.stringify(sent.map((x) => Object.keys(x))));
    check("5: the missing item keeps missing: true", sent.find((x) => x.id === m.id)?.missing === true);
    check("5: the unflagged item has no missing key", sent.find((x) => x.id === a.id)?.missing === undefined);
  });

  /* Case 6: rule reasons (MockCoach.pick). */
  await runCase("case 6", () => {
    const mock = new FA.MockCoach();
    const top = (over) => FA.rankAssignments([item({ title: "Reading response 71", days: 1, ...over })], {}, [])[0];
    const missingReason = mock.pick([top({ days: -3, missing: true })]).reason;
    check("6: missing top item -> mentions Blackbaud and missing", /blackbaud/i.test(missingReason) && /missing/i.test(missingReason), missingReason);
    const pastReason = mock.pick([top({ days: -2 })]).reason;
    check("6: unflagged past due starts 'Was due'", pastReason.startsWith("Was due"), pastReason);
    check("6: unflagged past due says to tick the check mark", pastReason.includes("✓"), pastReason);
    check("6: unflagged past due avoids missing/overdue/late", NEUTRAL_WORDS(pastReason), pastReason);
    check("6: due-soon reason unchanged", mock.pick([top({ days: 0.4 })]).reason === `Due in ${Math.round(0.4 * 24)}h.`, mock.pick([top({ days: 0.4 })]).reason);
    check("6: test reason unchanged", mock.pick([top({ days: 5, type: "test" })]).reason === "Test coming up. Studying early beats the night before.");
    check("6: default reason unchanged", mock.pick([top({ days: 5 })]).reason === "Most urgent on your list.");
  });

  /* Case 7: panic plan notes (MockCoach.panicPlan). */
  await runCase("case 7", () => {
    const pd = item({ title: "Reading response 81", days: -2 });
    const miss = item({ title: "Reading response 82", days: -3, missing: true });
    const soon = item({ title: "Reading response 83", days: 0.5 });
    const ranked = FA.rankAssignments([pd, miss, soon], {}, []);
    const plan = new FA.MockCoach().panicPlan(ranked, 240);
    const noteOf = (a) => plan.blocks.find((b) => b.assignmentId === a.id)?.note;
    check("7: all 3 items got a block", [pd, miss, soon].every((a) => noteOf(a) !== undefined), JSON.stringify(plan.blocks.map((b) => b.note)));
    check("7: unflagged past-due note is neutral", noteOf(pd) && NEUTRAL_WORDS(noteOf(pd)) && /was due/i.test(noteOf(pd)), noteOf(pd));
    check("7: missing note says Blackbaud marked it missing", /blackbaud marked it missing/i.test(noteOf(miss) || ""), noteOf(miss));
    check("7: due-soon note unchanged", /^worth /.test(noteOf(soon) || ""), noteOf(soon));
    check("7: notes stay under 80 chars", plan.blocks.every((b) => !b.note || b.note.length < 80));
  });

  /* Case 8: brain text that claims a flag Blackbaud never set is replaced. */
  await runCase("case 8", async () => {
    const pd = item({ title: "Reading response 91", days: -2 });
    const miss = item({ title: "Reading response 92", days: -3, missing: true });
    const claude = new FA.ClaudeCoach();

    bridgeResult = () => ({ id: pd.id, reason: "This is overdue, do it now" });
    let r = await claude.pick(FA.rankAssignments([pd], {}, []));
    check("8: 'overdue' on unflagged work -> the rule reason", r.reason.startsWith("Was due") && NEUTRAL_WORDS(r.reason), r.reason);

    bridgeResult = () => ({ id: miss.id, reason: "This is missing, get it in" });
    r = await claude.pick(FA.rankAssignments([miss], {}, []));
    check("8: 'missing' on a missing item is kept as-is", r.reason === "This is missing, get it in", r.reason);

    const pd2 = item({ title: "Reading response 93", days: -2 });
    bridgeResult = () => ({ id: pd2.id, reason: "Short one, knock it out first" });
    r = await claude.pick(FA.rankAssignments([pd2], {}, []));
    check("8: neutral brain text on unflagged work is kept", r.reason === "Short one, knock it out first", r.reason);

    const ranked = FA.rankAssignments([pd, miss], {}, []);
    bridgeResult = () => ({
      order: [
        { id: pd.id, minutes: 30, note: "This is overdue, hurry" },
        { id: miss.id, minutes: 30, note: "missing, do first" },
      ],
      sacrifices: [],
      pep: "go",
    });
    const plan = await claude.panicPlan(ranked, 120);
    const noteOf = (a) => plan.blocks.find((b) => b.assignmentId === a.id)?.note;
    check("8: panic note 'overdue' on unflagged work -> the rule note", /^was due/i.test(noteOf(pd) || "") && NEUTRAL_WORDS(noteOf(pd)), noteOf(pd));
    check("8: panic note 'missing' on a missing item is kept", noteOf(miss) === "missing, do first", noteOf(miss));
  });

  /* Case 9: ranking is unchanged. Past-due work still ranks first (Ben, Dec 1). */
  await runCase("case 9", () => {
    const pd = item({ title: "Reading response 101", days: -2 });
    const tomorrow = item({ title: "Reading response 102", days: 1 });
    const ranked = FA.rankAssignments([tomorrow, pd], {}, []);
    check("9: 2 days past due still ranks above due tomorrow", ranked[0]?.id === pd.id, ranked.map((a) => a.title).join(" > "));
    check("9: lib/priority.js still marks it behind", FA.isBehind(ranked[0]) === true);
  });

  /* ---- Task 3: the portal overlay badge. ---- */

  /* Case 10: badgeFor says MISSING only for Blackbaud's flag. */
  await runCase("case 10", () => {
    const src = fs.readFileSync(path.join(root, "overlay", "coach-overlay.js"), "utf8");
    const start = src.indexOf("function badgeFor(a)");
    // Loud failure: a rename must not let this case pass silently.
    if (start < 0) throw new Error("function badgeFor(a) not found in overlay/coach-overlay.js");
    const end = src.indexOf("\n  }\n", start);
    if (end < 0) throw new Error("end of badgeFor not found");
    const badgeSrc = src.slice(start, end + 5);

    const startHere = item({ title: "Reading response 111", days: 1 });
    const make = () => vm.createContext({
      document: { createElement: () => ({ dataset: {}, className: "", textContent: "", title: "" }) },
      pick: { assignment: { id: startHere.id }, reason: "Start with this one" },
      FA: { hoursUntil: FA.hoursUntil },
    });
    const badge = (a) => {
      const ctx = make();
      return vm.runInContext(`${badgeSrc}; badgeFor`, ctx)(a);
    };

    const pickBadge = badge(startHere);
    check("10: the pick -> START HERE", pickBadge.textContent === "▶ START HERE" && /fa-badge-start/.test(pickBadge.className), pickBadge.textContent);
    const miss = badge(item({ title: "Reading response 112", days: -3, missing: true }));
    check("10: a.missing -> red badge reading MISSING", miss.textContent === "MISSING" && /fa-badge-overdue/.test(miss.className), `${miss.className} / ${miss.textContent}`);
    const past = badge(item({ title: "Reading response 113", days: -2 }));
    check("10: unflagged past due -> neutral dot badge", /fa-badge-dot/.test(past.className) && !/fa-badge-overdue/.test(past.className), past.className);
    check("10: unflagged past due text starts 'was due'", past.textContent.startsWith("was due"), past.textContent);
    check("10: unflagged past due avoids missing/overdue/late", NEUTRAL_WORDS(past.textContent) && NEUTRAL_WORDS(past.title), `${past.textContent} / ${past.title}`);
    const soon = badge(item({ title: "Reading response 114", days: 10 / 24 }));
    check("10: due in 10h -> due soon", soon.textContent === "due soon", soon.textContent);
    const later = badge({ ...item({ title: "Reading response 115", days: 5 }), estMin: 30 });
    check("10: due in 5 days -> ~30m", later.textContent === "~30m", later.textContent);
  });

  console.log(results.join("\n"));
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
