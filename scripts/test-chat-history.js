/**
 * scripts/test-chat-history.js - Tests for FA.chatContextForBrain (lib/snapshot.js),
 * the context the coach chat gets so it can review a class's full assignment
 * history. Plain node, no dependencies.
 * Run: node scripts/test-chat-history.js
 *
 * Covers: whole-class history for a nickname question ("precalc"), finished
 * statuses, the privacy allowlist, now/timeZone, the size caps (150 index rows,
 * 40 history rows), the real ClaudeCoach.chat payload, and the panel wiring.
 */
const fs = require("fs");
const path = require("path");

globalThis.FA = {};
// ClaudeCoach reads its bridge settings from chrome.storage and posts with fetch.
globalThis.chrome = {
  storage: {
    local: {
      get: async () => ({ settings: { bridgeUrl: "https://coach.example.test", bridgeToken: "test-code" } }),
    },
  },
};
let lastBody = null;
globalThis.fetch = async (_url, init) => {
  lastBody = JSON.parse(init.body);
  return { json: async () => ({ ok: true, result: { reply: "ok" } }) };
};
for (const file of [["adapters", "schema.js"], ["lib", "priority.js"], ["lib", "snapshot.js"], ["lib", "ai.js"]]) {
  require(path.join(__dirname, "..", ...file));
}

const INDEX_CAP = 150;
const HISTORY_CAP = 40;

/* ---------------------------- fixtures ---------------------------- */

const STUDENT_NAME = "Jordan Testwell";
const SCHOOL = "Lakeview Preparatory Academy";
const TEACHER = "Ms. Ada Teacherson";
const TEACHER_EMAIL = "ada.teacherson@lakeview.example.test";
const ICAL_URL = "https://portal.example.test/ical/SECRET-FEED-TOKEN.ics";
const PORTAL_URL = "https://lakeview.myschoolapp.com/app/student#assignmentdetail/9001";
const DRIVE_URL = "https://drive.google.com/file/d/FAKEDRIVEID/view";

const PRECALC = "Advanced Algebra and Pre-Calculus - 1";
const OTHER_CLASSES = [
  { course: "Chemistry Honors", prefix: "Lab" },
  { course: "World History", prefix: "Reading" },
  { course: "Latin II", prefix: "Translation" },
  { course: "English 10: Literature", prefix: "Essay" },
];

const dayMs = 86400000;
const due = (days) => new Date(Date.now() + days * dayMs).toISOString();

let uid = 0;
// Shaped like a normalized Blackbaud assignment, including the fields that must never leave the device.
function makeItem({ title, course, sectionId, days, finished = false, status = -1, description }) {
  uid += 1;
  return {
    id: `a${uid}`,
    title,
    course,
    type: "homework",
    dueDate: due(days),
    description: description ?? `Instructions ${uid}: do the practice set on page ${uid}.`,
    links: [{ title: "Packet", url: DRIVE_URL }],
    url: PORTAL_URL,
    raw: { student: STUDENT_NAME, teacherEmail: TEACHER_EMAIL, assignment_id: 900000 + uid },
    finished,
    status,
    missing: false,
    late: false,
    hasAttachments: true,
    sectionId,
  };
}

// 18 precalc items: 6 past and finished (statuses 4,4,4,1,1,1) and 12 unfinished due in 4..15 days.
function precalcItems() {
  const titles = [];
  for (let n = 20; n <= 35; n++) titles.push(`Assignment ${n}`);
  titles.push("Quiz 4", "Notebook Check");
  const items = [];
  const pastStatuses = [4, 4, 4, 1, 1, 1];
  titles.forEach((title, i) => {
    if (i < 6) {
      items.push(makeItem({ title, course: PRECALC, sectionId: 1, days: -(i + 3), finished: true, status: pastStatuses[i] }));
    } else {
      items.push(makeItem({ title, course: PRECALC, sectionId: 1, days: 4 + (i - 6), finished: false }));
    }
  });
  return items;
}

// 16 items per other class: 12 past and finished, 4 unfinished due within 3 days.
function otherItems({ course, prefix }, sectionId) {
  const items = [];
  for (let n = 1; n <= 16; n++) {
    const title = `${prefix} ${n}`;
    if (n <= 12) {
      items.push(makeItem({ title, course, sectionId, days: -n, finished: true, status: n % 4 === 0 ? 1 : 4 }));
    } else {
      items.push(makeItem({ title, course, sectionId, days: (n - 12) * 0.7, finished: false }));
    }
  }
  return items;
}

function snapshotFrom(items, classNames) {
  return {
    builtAt: new Date().toISOString(),
    source: "blackbaud",
    student: { name: STUDENT_NAME, school: SCHOOL, schoolYear: "2026 - 2027" },
    classes: classNames.map((course, i) => ({ sectionId: i + 1, course, teacher: TEACHER, academic: true })),
    assignments: items.filter((a) => !a.finished),
    finished: items.filter((a) => a.finished),
    grades: {},
    topics: {},
    schedule: [],
    icalLink: ICAL_URL,
    errors: [],
  };
}

const precalc = precalcItems();
const others = OTHER_CLASSES.flatMap((c, i) => otherItems(c, i + 2));
const allItems = [...precalc, ...others];
const snapshot = snapshotFrom(allItems, [PRECALC, ...OTHER_CLASSES.map((c) => c.course)]);
// Eight soonest unfinished items from the other classes: the panel's ranked list.
// Why this shape: 48 past non-precalc items plus 12 upcoming precalc items outside
// `ranked` means a selector that takes past items before matched upcoming ones
// drops precalc work, so case 1 proves the selection order and not just the match.
const ranked = others
  .filter((a) => !a.finished)
  .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
  .slice(0, 8);

const PRECALC_QUESTION = [{ role: "user", text: "pull up all my precalc assignmetns" }];
const byId = new Map(allItems.map((a) => [a.id, a]));

// A year of work: `perClass` items in each of `classNames`, 60% already finished.
function makeYear(classNames, perClass, descLen) {
  const items = [];
  classNames.forEach((course, ci) => {
    for (let n = 1; n <= perClass; n++) {
      const finished = n <= perClass * 0.6;
      const days = finished ? -n : n * 0.5;
      const filler = "lorem ipsum dolor sit amet ".repeat(Math.ceil(descLen / 27)).slice(0, descLen);
      items.push(makeItem({ title: `Item ${ci}-${n}`, course, sectionId: ci + 1, days, finished, status: finished ? 4 : -1, description: filler }));
    }
  });
  return items;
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

const idsOf = (rows) => new Set(rows.map((r) => r.id));
const HISTORY_KEYS = new Set(["id", "title", "course", "type", "due", "status", "description", "descriptionTruncated", "hasAttachments"]);
const INDEX_KEYS = new Set(["id", "title", "course", "type", "due", "status"]);
const sizeOf = (ctx) => Buffer.byteLength(JSON.stringify(ctx), "utf8");

(async () => {
  /* Case 1: the whole precalc class, in the index and with instructions. */
  for (const [label, opts] of [
    ["snapshot as source", { assignments: [] }],
    ["panel list as source", { assignments: allItems }],
  ]) {
    await runCase(`case 1 (${label})`, () => {
      const ctx = FA.chatContextForBrain(snapshot, { ...opts, ranked, messages: PRECALC_QUESTION });
      const indexIds = idsOf(ctx.assignmentIndex);
      const historyIds = idsOf(ctx.assignmentHistory);
      check(`1 ${label}: all 18 precalc items in assignmentIndex`, precalc.length === 18 && precalc.every((a) => indexIds.has(a.id)));
      check(`1 ${label}: all 18 precalc items in assignmentHistory`, precalc.every((a) => historyIds.has(a.id)));
      check(
        `1 ${label}: history carries exact descriptions`,
        ctx.assignmentHistory.filter((r) => byId.get(r.id)?.course === PRECALC).every((r) => r.description === byId.get(r.id).description)
      );
      check(`1 ${label}: history at most ${HISTORY_CAP} rows`, ctx.assignmentHistory.length <= HISTORY_CAP, String(ctx.assignmentHistory.length));
      check(`1 ${label}: index[0] is precalc`, ctx.assignmentIndex[0]?.course === PRECALC);
      const firstOther = ctx.assignmentIndex.findIndex((r) => r.course !== PRECALC);
      const lastPrecalc = ctx.assignmentIndex.map((r) => r.course).lastIndexOf(PRECALC);
      check(`1 ${label}: matched class rows come before unrelated rows`, firstOther === -1 || lastPrecalc < firstOther);
    });
  }

  /* Case 2: finished work keeps a finished status. */
  await runCase("case 2", () => {
    const ctx = FA.chatContextForBrain(snapshot, { ranked, messages: PRECALC_QUESTION });
    const finished = precalc.filter((a) => a.finished);
    const rowOf = (a) => ctx.assignmentIndex.find((r) => r.id === a.id);
    check("2: 6 finished precalc rows present", finished.length === 6 && finished.every((a) => rowOf(a)));
    check("2: status 4 shows graded", finished.filter((a) => a.status === 4).every((a) => rowOf(a)?.status === "graded"));
    check("2: status 1 shows completed", finished.filter((a) => a.status === 1).every((a) => rowOf(a)?.status === "completed"));
  });

  /* Case 3: privacy. Nothing identifying, no raw records, no URLs. */
  await runCase("case 3", () => {
    const ctx = FA.chatContextForBrain(snapshot, { assignments: allItems, ranked, messages: PRECALC_QUESTION, focus: precalc[8] });
    const json = JSON.stringify(ctx);
    for (const key of ['"raw"', '"links"', '"url"']) check(`3: no ${key} key`, !json.includes(key));
    const secrets = {
      "drive link": "FAKEDRIVEID",
      "portal url": "myschoolapp.com",
      "calendar feed": "SECRET-FEED-TOKEN",
      "student first name": "Jordan",
      "student last name": "Testwell",
      "school name": "Lakeview",
      "teacher name": "Teacherson",
      "teacher email": "ada.teacherson@",
    };
    for (const [what, needle] of Object.entries(secrets)) check(`3: no ${what}`, !json.includes(needle));
    check("3: history keys are allowlisted", ctx.assignmentHistory.every((r) => Object.keys(r).every((k) => HISTORY_KEYS.has(k))));
    check("3: index keys are allowlisted", ctx.assignmentIndex.every((r) => Object.keys(r).every((k) => INDEX_KEYS.has(k))));
  });

  /* Case 4: nicknames put the right class first. */
  await runCase("case 4", () => {
    const wanted = {
      precalc: PRECALC, calc: PRECALC, math: PRECALC,
      chem: "Chemistry Honors", history: "World History", latin: "Latin II", english: "English 10: Literature",
    };
    for (const [term, course] of Object.entries(wanted)) {
      const ctx = FA.chatContextForBrain(snapshot, { ranked, messages: [{ role: "user", text: `help me review my ${term} work` }] });
      check(`4: "${term}" puts ${course} first`, ctx.assignmentIndex[0]?.course === course, ctx.assignmentIndex[0]?.course);
    }
  });

  /* Case 5: no snapshot is fine. */
  await runCase("case 5", () => {
    for (const ctx of [FA.chatContextForBrain(null), FA.chatContextForBrain(undefined, {})]) {
      check(
        "5: empty context for a missing snapshot",
        Array.isArray(ctx.classes) && ctx.classes.length === 0 &&
          ctx.assignmentIndex.length === 0 && ctx.assignmentHistory.length === 0 && ctx.assignmentCoverage.total === 0
      );
    }
  });

  /* Case 6: the server stops printing "Current time: not supplied". */
  await runCase("case 6", () => {
    const ctx = FA.chatContextForBrain(snapshot, { ranked, messages: PRECALC_QUESTION });
    const skew = Math.abs(new Date(ctx.now).getTime() - Date.now());
    check("6: now is an ISO time within 60 s", Number.isFinite(skew) && skew < 60000, `${skew} ms`);
    check("6: timeZone is the local zone", ctx.timeZone === Intl.DateTimeFormat().resolvedOptions().timeZone, ctx.timeZone);
  });

  /* Case 7: size caps. 150 index rows, 40 history rows, 1600-char descriptions. */
  await runCase("case 7", () => {
    // Stress: 600 items, 3000-char descriptions, 120 of them in the matched class.
    const stressClasses = [PRECALC, ...OTHER_CLASSES.map((c) => c.course)];
    const stressItems = makeYear(stressClasses, 120, 3000);
    const stressPrecalcIds = stressItems.filter((a) => a.course === PRECALC).map((a) => a.id);
    const stressSnap = snapshotFrom(stressItems, stressClasses);
    const stressRanked = stressItems.filter((a) => !a.finished && a.course !== PRECALC).slice(0, 8);
    const stress = FA.chatContextForBrain(stressSnap, { assignments: stressItems, ranked: stressRanked, messages: PRECALC_QUESTION });
    const stressBytes = sizeOf(stress);
    const stressIndexIds = idsOf(stress.assignmentIndex);
    check("7 stress: 600 items in", stressItems.length === 600);
    check(`7 stress: index length ${INDEX_CAP}`, stress.assignmentIndex.length === INDEX_CAP, String(stress.assignmentIndex.length));
    check("7 stress: every matched-class item still in the index", stressPrecalcIds.every((id) => stressIndexIds.has(id)));
    check(`7 stress: history at most ${HISTORY_CAP} rows`, stress.assignmentHistory.length <= HISTORY_CAP, String(stress.assignmentHistory.length));
    check("7 stress: coverage.indexed 150, omittedFromIndex 450", stress.assignmentCoverage.indexed === INDEX_CAP && stress.assignmentCoverage.omittedFromIndex === 450);
    check(
      "7 stress: history descriptions capped at 1600 and flagged truncated",
      stress.assignmentHistory.every((r) => r.description.length <= 1600 && r.descriptionTruncated === true)
    );
    check("7 stress: under 250000 bytes", stressBytes < 250000, `${stressBytes} bytes`);

    // Realistic: a ~150-item year, ~300-char descriptions.
    const yearClasses = [PRECALC, ...OTHER_CLASSES.map((c) => c.course), "Studio Art"];
    const yearItems = makeYear(yearClasses, 30, 300);
    const yearSnap = snapshotFrom(yearItems, yearClasses);
    const yearRanked = yearItems.filter((a) => !a.finished && a.course !== PRECALC).slice(0, 8);
    const year = FA.chatContextForBrain(yearSnap, { assignments: yearItems, ranked: yearRanked, messages: PRECALC_QUESTION });
    const yearBytes = sizeOf(year);
    check("7 year: 150 items all indexed, nothing omitted", yearItems.length === 150 && year.assignmentIndex.length === 150 && year.assignmentCoverage.omittedFromIndex === 0);
    check("7 year: under 250000 bytes", yearBytes < 250000, `${yearBytes} bytes`);

    const mainBytes = sizeOf(FA.chatContextForBrain(snapshot, { assignments: allItems, ranked, messages: PRECALC_QUESTION }));
    console.log(`SIZES: 82-item fixture ${mainBytes} bytes; realistic 150-item year ${yearBytes} bytes (~${Math.round(yearBytes / 4)} tokens); 600-item stress ${stressBytes} bytes (~${Math.round(stressBytes / 4)} tokens)`);
  });

  /* Case 8: end to end through the real ClaudeCoach.chat. */
  await runCase("case 8", async () => {
    const ctx = FA.chatContextForBrain(snapshot, { assignments: allItems, ranked, messages: PRECALC_QUESTION });
    const coach = new FA.ClaudeCoach();
    lastBody = null;
    await coach.chat(PRECALC_QUESTION, { ranked, brain: ctx });
    const sent = lastBody?.payload?.context;
    const sentIds = idsOf(sent?.assignmentIndex || []);
    check("8: bridge method is chat", lastBody?.method === "chat");
    check("8: payload.context.assignmentIndex has every precalc id", Boolean(sent) && precalc.every((a) => sentIds.has(a.id)));
    check("8: payload.context.timeZone is set", typeof sent?.timeZone === "string" && sent.timeZone.length > 0);
  });

  /* Case 9: both chats in the panel go through chatBrain; the explain call is untouched. */
  await runCase("case 9", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "sidepanel", "panel.js"), "utf8");
    const brainLineBefore = (marker) => {
      const at = src.indexOf(marker);
      if (at < 0) return "";
      const start = src.lastIndexOf("brain:", at);
      return start < 0 ? "" : src.slice(start, src.indexOf("\n", start));
    };
    check("9: work chat brain line uses chatBrain(", brainLineBefore("FA.coach.chat(current.thread").includes("chatBrain("));
    check("9: general chat brain line uses chatBrain(", brainLineBefore("FA.coach.chat(chatHistory").includes("chatBrain("));
    const count = (needle) => src.split(needle).length - 1;
    check("9: exactly one FA.chatContextForBrain(snapshot call", count("FA.chatContextForBrain(snapshot") === 1, String(count("FA.chatContextForBrain(snapshot")));
    const explain = "FA.snapshotForBrain(snapshot, { maxAssignments: 0 })";
    check("9: exactly one snapshotForBrain maxAssignments-0 call (explain)", count(explain) === 1, String(count(explain)));
  });

  console.log(results.join("\n"));
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
