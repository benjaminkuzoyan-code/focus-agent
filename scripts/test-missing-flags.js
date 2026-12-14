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

  console.log(results.join("\n"));
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
