/**
 * scripts/test-chat-history.js - Tests for FA.chatContextForBrain (lib/snapshot.js),
 * the context the coach chat gets so it can review a class's full assignment
 * history. Plain node, no dependencies.
 * Run: node scripts/test-chat-history.js
 *
 * Covers: whole-class history for a nickname question ("precalc"), finished
 * statuses, the privacy allowlist, now/timeZone, the size caps (150 index rows,
 * 40 history rows), the real ClaudeCoach.chat payload, the panel wiring, and
 * class matching that sticks across follow-ups that don't name the class (and
 * doesn't fire on short everyday words like "try" or "story").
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
    const yearItems = makeYear(yearClasses, 25, 300);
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

  /* ---- Cases 10-14: the class the student asked about survives follow-ups. ---- */

  const COACH_REPLIES = ["Here is what I found.", "Want me to make a study plan from these?", "Sounds good, which one first?"];
  const CHEM = "Chemistry Honors";

  // User texts, each followed by a neutral coach reply (the real roles are "user" and "coach").
  function conversation(...userTexts) {
    return userTexts.flatMap((text, i) => [
      { role: "user", text },
      { role: "coach", text: COACH_REPLIES[i % COACH_REPLIES.length] },
    ]);
  }

  // Only the last 3 user messages: what the old code looked at.
  function lastThreeUserMessages(messages) {
    return messages.filter((m) => m.role === "user").slice(-3);
  }

  const countOfCourse = (course) => allItems.filter((a) => a.course === course).length;

  // True when every row of `course` is in the index and all of them come before any other course.
  function blockFirst(index, course) {
    const courses = index.map((r) => r.course);
    const inIndex = courses.filter((c) => c === course).length;
    const firstOther = courses.findIndex((c) => c !== course);
    return inIndex === countOfCourse(course) && (firstOther === -1 || courses.lastIndexOf(course) < firstOther);
  }

  const historyCount = (ctx, course) => ctx.assignmentHistory.filter((r) => byId.get(r.id)?.course === course).length;
  const contextFor = (messages, focus = null) => FA.chatContextForBrain(snapshot, { ranked, messages, focus });

  /* Case 10: the live conversation. Precalc is named once, then follow-ups never name it. */
  await runCase("case 10", () => {
    const texts = [
      "hey coach, i have a precalc final coming up can you help me prepare for it by bringing up all my past precalc assignmetns?",
      "just all the stuff after the last test",
      "no not the stats stuff",
      "yes",
      "na you do it",
    ];
    for (let n = 1; n <= texts.length; n++) {
      const ctx = contextFor(conversation(...texts.slice(0, n)));
      const inHistory = historyCount(ctx, PRECALC);
      const firstOther = ctx.assignmentIndex.findIndex((r) => r.course !== PRECALC);
      check(`10 msg ${n}: all 18 precalc items in assignmentHistory`, inHistory === 18, `${inHistory}/18`);
      check(`10 msg ${n}: precalc rows come first in assignmentIndex`, blockFirst(ctx.assignmentIndex, PRECALC), `first other row at ${firstOther}`);
    }
  });

  /* Case 11: the student switches class. The newest class named wins. */
  await runCase("case 11", () => {
    const switched = ["pull up all my precalc assignmetns", "yes", "ok", "ok now help me with chem"];
    const ctxA = contextFor(conversation(...switched));
    const chemRows = ctxA.assignmentIndex.map((r) => r.course);
    check("11 switch: Chemistry rows come first in assignmentIndex", blockFirst(ctxA.assignmentIndex, CHEM));
    check("11 switch: all 16 Chemistry items in assignmentHistory", historyCount(ctxA, CHEM) === 16, `${historyCount(ctxA, CHEM)}/16`);
    check("11 switch: precalc not forced into the matched block", chemRows.indexOf(PRECALC) > chemRows.lastIndexOf(CHEM));

    const ctxB = contextFor(conversation(...switched, "yes", "next", "sure"));
    check("11 after switch: Chemistry still comes first, not precalc", blockFirst(ctxB.assignmentIndex, CHEM));
  });

  /* Case 12: long gap. Precalc named once, then six short follow-ups. */
  await runCase("case 12", () => {
    const followUps = ["yes", "ok", "next", "sure", "keep going", "thanks"];
    const lostHistory = [];
    const lostOrder = [];
    followUps.forEach((_, i) => {
      const ctx = contextFor(conversation("pull up all my precalc assignmetns", ...followUps.slice(0, i + 1)));
      if (historyCount(ctx, PRECALC) !== 18) lostHistory.push(i + 1);
      if (!blockFirst(ctx.assignmentIndex, PRECALC)) lostOrder.push(i + 1);
    });
    check("12 follow-ups: all 18 precalc items in history after every follow-up", lostHistory.length === 0, `failed after follow-up ${lostHistory.join(", ")}`);
    check("12 follow-ups: precalc rows first after every follow-up", lostOrder.length === 0, `failed after follow-up ${lostOrder.join(", ")}`);
  });

  /* Case 13: no class named, and the focus guard. Older messages change nothing. */
  await runCase("case 13", () => {
    const sameOutput = (a, b) =>
      JSON.stringify(a.assignmentIndex) === JSON.stringify(b.assignmentIndex) &&
      JSON.stringify(a.assignmentHistory) === JSON.stringify(b.assignmentHistory);

    const noClass = conversation("can we go over the lab stuff", "what about the essay one", "yes", "ok", "next");
    check("13 no class: older messages change nothing", sameOutput(contextFor(noClass), contextFor(lastThreeUserMessages(noClass))));

    const coachOnly = [{ role: "coach", text: COACH_REPLIES[0] }];
    const expected = Math.min(HISTORY_CAP, allItems.length);
    const empty = contextFor([]);
    const quiet = contextFor(coachOnly);
    check(
      "13 no class: empty and coach-only messages don't throw and fill history to the cap",
      empty.assignmentHistory.length === expected && quiet.assignmentHistory.length === expected,
      `${empty.assignmentHistory.length} and ${quiet.assignmentHistory.length}, want ${expected}`
    );

    const focused = conversation("help me with chem", "yes", "ok", "next");
    check(
      "13 focus: with a focus assignment, older messages change nothing",
      sameOutput(contextFor(focused, precalc[8]), contextFor(lastThreeUserMessages(focused), precalc[8]))
    );
  });

  /* Case 14: short everyday words must not flip the class; real nicknames still do. */
  await runCase("case 14", () => {
    // A word that matches no class gives the same output as a message with no class in it.
    const baseline = contextFor([{ role: "user", text: "yes" }]);
    for (const word of ["try", "story", "lish", "tory"]) {
      const ctx = contextFor([{ role: "user", text: word }]);
      const same = JSON.stringify(ctx.assignmentIndex) === JSON.stringify(baseline.assignmentIndex);
      check(`14: "${word}" matches no class`, same, `index[0] is ${ctx.assignmentIndex[0]?.course}`);
    }
    const wanted = {
      precalc: PRECALC, precalculus: PRECALC, calc: PRECALC,
      chem: CHEM, chemistry: CHEM, history: "World History", hist: "World History",
      latin: "Latin II", english: "English 10: Literature",
    };
    for (const [word, course] of Object.entries(wanted)) {
      const ctx = contextFor([{ role: "user", text: word }]);
      check(`14: "${word}" still picks ${course}`, blockFirst(ctx.assignmentIndex, course), ctx.assignmentIndex[0]?.course);
    }
  });

  console.log(results.join("\n"));
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
