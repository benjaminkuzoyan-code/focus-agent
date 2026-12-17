/**
 * lib/snapshot.js - The Student Snapshot: everything the coach knows, in one object.
 *
 * The pivot: the extension no longer just reads the assignment list — it reads
 * the whole portal (classes, grades, schedule, topics, assignment text) and
 * builds ONE normalized snapshot that every feature consumes:
 *
 *   {
 *     builtAt:     ISO timestamp
 *     source:      "blackbaud" | "canvas" | ...
 *     student:     { name, school, schoolYear }          — no ids, no email
 *     classes:     [{ sectionId, course, block, teacher, grade, ... }]
 *     assignments: [Assignment + description/sectionId/status/late/missing]   unfinished only
 *     finished:    [Assignment]                            — graded / completed work
 *     grades:      { [sectionId]: [GradedAssignment] }
 *     schedule:    [{ title, start, end, sectionId, room }]   next 7 days
 *     topics:      { [sectionId]: [Topic] }
 *     icalLink:    string                                  — personal feed URL
 *     errors:      [string]                                — parts that failed to load
 *   }
 *
 * Built inside the portal tab (content script) because that's where the
 * cookies are. Cached in chrome.storage.local so the side panel, popup and
 * background worker can use it after the tab closes. NEVER sent anywhere
 * as-is: FA.snapshotForBrain() and FA.chatContextForBrain() strip it down
 * before anything goes to Claude.
 */
(() => {
  const FA = (globalThis.FA = globalThis.FA || {});

  const SNAPSHOT_KEY = "studentSnapshot";

  /** Run a list of async jobs, tolerating individual failures. */
  async function settle(jobs) {
    const results = await Promise.allSettled(jobs.map((fn) => fn()));
    return results.map((r) => (r.status === "fulfilled" ? r.value : null));
  }

  /**
   * Build a fresh snapshot from whichever adapter claims this page.
   * Adapters that only implement fetchAssignments() still work — the other
   * sections just come back empty.
   */
  FA.buildSnapshot = async function buildSnapshot(adapter) {
    const has = (m) => typeof adapter[m] === "function";
    const errors = [];
    const note = (what) => (e) => {
      errors.push(`${what}: ${e.message}`);
      return null;
    };

    const [profile, classes, assignments, schedule, icalLink] = await settle([
      () => (has("fetchProfile") ? adapter.fetchProfile().catch(note("profile")) : null),
      () => (has("fetchClasses") ? adapter.fetchClasses().catch(note("classes")) : []),
      () => adapter.fetchAssignments({ includeFinished: true }).catch(note("assignments")),
      () => (has("fetchSchedule") ? adapter.fetchSchedule(new Date(), 7).catch(note("schedule")) : []),
      () => (has("fetchICalLink") ? adapter.fetchICalLink().catch(note("ical")) : ""),
    ]);

    const all = assignments || [];

    // A class is academic if the adapter says so OR it has assignments —
    // study hall and assembly never do; a history class with no grades yet does.
    const withWork = new Set(all.map((a) => a.sectionId).filter(Boolean));
    for (const c of classes || []) {
      if (withWork.has(c.sectionId)) c.academic = true;
    }

    // Grades + topics are per-class; fan out over academic sections only.
    const academic = (classes || []).filter((c) => c.academic);
    const grades = {};
    const topics = {};
    if (has("fetchGrades") || has("fetchTopics")) {
      await Promise.all(
        academic.map(async (c) => {
          if (has("fetchGrades")) grades[c.sectionId] = (await adapter.fetchGrades(c).catch(note(`grades ${c.course}`))) || [];
          if (has("fetchTopics")) topics[c.sectionId] = (await adapter.fetchTopics(c).catch(note(`topics ${c.course}`))) || [];
        })
      );
    }
    return {
      builtAt: new Date().toISOString(),
      source: all[0]?.source || adapter.name || "unknown",
      student: profile
        ? { name: profile.name, school: profile.school, schoolYear: profile.schoolYear }
        : null,
      // Teacher emails are never used by anything; don't keep them on the device.
      classes: (classes || []).map((c) => { const { teacherEmail, ...rest } = c; return rest; }),
      assignments: all.filter((a) => !a.finished),
      finished: all.filter((a) => a.finished),
      grades,
      schedule: schedule || [],
      topics,
      icalLink: icalLink || "",
      errors,
    };
  };

  FA.saveSnapshot = async function saveSnapshot(snapshot) {
    await chrome.storage.local.set({ [SNAPSHOT_KEY]: snapshot });
  };

  FA.loadSnapshot = async function loadSnapshot() {
    const obj = await chrome.storage.local.get(SNAPSHOT_KEY);
    return obj[SNAPSHOT_KEY] || null;
  };

  /* ------------------------------------------------------------------ *
   * Derived views — small helpers so features don't re-derive the same
   * things from the raw snapshot.
   * ------------------------------------------------------------------ */

  /** Class lookup by the course string assignments carry. */
  FA.classForAssignment = function classForAssignment(snapshot, assignment) {
    if (assignment.sectionId) {
      const bySection = snapshot.classes.find((c) => c.sectionId === assignment.sectionId);
      if (bySection) return bySection;
    }
    return snapshot.classes.find((c) => c.course === assignment.course) || null;
  };

  /** Grade trend for a class: last N graded items with percentages. */
  FA.gradeTrend = function gradeTrend(snapshot, sectionId, n = 5) {
    const rows = (snapshot.grades[sectionId] || [])
      .filter((g) => g.percentage != null)
      .sort((a, b) => (a.dueDate > b.dueDate ? 1 : -1));
    return rows.slice(-n).map((g) => ({ title: g.title, pct: g.percentage, letter: g.letter }));
  };

  /** Where the student is at risk: low grade, and missing/late work, only as Blackbaud itself flags it. */
  FA.riskReport = function riskReport(snapshot) {
    const risks = [];
    for (const c of snapshot.classes.filter((x) => x.academic)) {
      const gs = snapshot.grades[c.sectionId] || [];
      const missing = gs.filter((g) => g.flags.missing).length;
      const late = gs.filter((g) => g.flags.late).length;
      if (c.grade != null && c.grade < 80) risks.push({ course: c.course, kind: "grade", detail: `${c.grade}% right now` });
      if (missing) risks.push({ course: c.course, kind: "missing", detail: `${missing} missing` });
      if (late) risks.push({ course: c.course, kind: "late", detail: `${late} late` });
    }
    for (const a of snapshot.assignments) {
      // Past due alone is not a risk: Blackbaud calls everything unticked "overdue", most of it is done.
      if (a.missing) risks.push({ course: a.course, kind: "missing", detail: a.title });
    }
    return risks;
  };

  /**
   * What goes to the AI. Principle: the brain gets what a good tutor would
   * be told, nothing that identifies the student or their school.
   *   - no names, ids, emails, teacher emails, raw portal objects
   *   - descriptions truncated; grades as numbers only
   */
  FA.snapshotForBrain = function snapshotForBrain(snapshot, { maxAssignments = 20 } = {}) {
    const cls = snapshot.classes
      .filter((c) => c.academic)
      .map((c) => ({
        course: c.course,
        grade: c.grade,
        recent: FA.gradeTrend(snapshot, c.sectionId, 4),
        topics: (snapshot.topics[c.sectionId] || []).slice(0, 6).map((t) => t.name),
      }));
    const asg = snapshot.assignments.slice(0, maxAssignments).map((a) => ({
      id: a.id,
      title: a.title,
      course: a.course,
      type: a.type,
      due: a.dueDate,
      points: a.points || undefined,
      late: a.late || undefined,
      missing: a.missing || undefined,
      description: a.description ? a.description.slice(0, 2000) : undefined,
    }));
    const sched = snapshot.schedule.slice(0, 40).map((s) => ({ title: s.title, start: s.start, end: s.end }));
    return { classes: cls, assignments: asg, schedule: sched, risks: FA.riskReport(snapshot) };
  };

  /* ------------------------------------------------------------------ *
   * Chat context: lets the coach review a whole class's coursework.
   * ------------------------------------------------------------------ */

  // The hosted coach bills per input token, so these caps are a cost control
  // as well as a privacy one (send the minimum a question needs).
  const HISTORY_CAP = 40;        // rows that carry instructions
  const INDEX_CAP = 150;         // compact one-line rows (the hosted server slices to 400 itself)
  const PREVIOUS_CAP = 24;       // past items kept for vague "help me study" questions
  const RANKED_KEPT = 8;         // impending work always gets room
  const DESCRIPTION_CAP = 1600;
  const DESCRIPTION_SCAN = 4000; // how much description text we search for query words

  // Words in a question that say nothing about which class it is about. The
  // 4+ letter ones (all, pull, show, every, back) must not feed the new
  // abbreviation match below.
  const IGNORED_WORDS = new Set(
    ("the and for with from that this my me help study test exam quiz previous past assignments " +
      "assignment week replan plan please can you it to of in on a an i is have want use look at " +
      "them those all pull show every back").split(" ")
  );

  // Students say 'math' even when their portal calls the class Algebra II,
  // Geometry, or Precalculus. Expand subject names, not arbitrary synonyms.
  const SUBJECT_GROUPS = [
    ["math", "maths", "mathematics", "algebra", "geometry", "calculus", "precalculus", "trigonometry", "statistics"],
    ["english", "literature"],
  ];

  /** Lowercase words and numbers in some text. */
  function wordsOf(text) {
    return String(text || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  }

  /** The meaningful words in some text, plus the other names of any subject named ("calculus" -> "math"). */
  function termsOf(text) {
    const terms = new Set(wordsOf(text).filter((w) => w.length > 2 && !IGNORED_WORDS.has(w)));
    for (const group of SUBJECT_GROUPS) {
      if (group.some((w) => terms.has(w))) group.forEach((w) => terms.add(w));
    }
    return terms;
  }

  /** The text of every user message, oldest first. Coach replies are not the student's question. */
  function userTexts(messages) {
    return messages.filter((m) => m?.role === "user").map((m) => m.text);
  }

  /** Does this term match some class? `courses` is a list of word lists, one per class. */
  function matchesSomeCourse(term, courses) {
    return courses.some((courseWords) => courseMatchesTerm(courseWords, term));
  }

  /**
   * What the student is asking about. textTerms (last 3 user messages plus the
   * open assignment's class) score titles and instructions. classTerms pick the
   * class; they usually equal textTerms, but follow-ups like "yes" don't name
   * the class, so they fall back to the class the student last named.
   */
  function questionTerms(messages, focus, courses) {
    const texts = userTexts(messages);
    const recent = texts.slice(-3).join(" ");
    const textTerms = termsOf(`${recent} ${focus?.course || ""}`);

    // The focus class is already a term, and a class named just now ("ok now
    // chem") must win over one named earlier, so stop here in both cases.
    const namesAClass = [...textTerms].some((t) => matchesSomeCourse(t, courses));
    if (focus || namesAClass) return { textTerms, classTerms: textTerms };

    // Walk back, newest first, to the last message that named a class. Without
    // this the class drops out of the history after a few short follow-ups
    // (live trace 2026-12-13: 35 precalc rows fell to 3).
    for (const text of texts.slice(0, -3).reverse()) {
      const classTerms = new Set([...termsOf(text)].filter((t) => matchesSomeCourse(t, courses)));
      if (classTerms.size) return { textTerms, classTerms };
    }
    return { textTerms, classTerms: textTerms };
  }

  /**
   * Does this class match one query term? Students say "precalc" or "chem",
   * portals say "Pre-Calculus" or "Chemistry". A term matches a whole course
   * word, or (4+ letters) the start of a course word or of two adjacent course
   * words joined ("precalc" -> "pre" + "calculus"). Starts only, never endings
   * or middles: short everyday words like "try" or "story" must not flip the
   * class to Chemistry or History.
   */
  function courseMatchesTerm(courseWords, term) {
    if (courseWords.includes(term)) return true;
    if (!/^\p{L}{4,}$/u.test(term)) return false;
    return courseWords.some((word, i) => `${word}${courseWords[i + 1] || ""}`.startsWith(term));
  }

  /**
   * One status word for the coach: what state is this item in? "missing" comes
   * only from Blackbaud's own flag. Past due and never ticked complete is
   * "past_due_unconfirmed" (most of it is done, the teacher never asks for the
   * tick), inside or outside the grace window. Never "overdue".
   */
  function statusOf(a, meta) {
    if (a.missing) return "missing";
    if (a.finished) return a.status === 4 ? "graded" : "completed";
    if (meta[a.id]?.done) return "done_here";
    return a.dueDate && new Date(a.dueDate).getTime() < Date.now() ? "past_due_unconfirmed" : "pending";
  }

  /** The one-line row shared by the index and the history. Explicit fields only, never a spread. */
  function indexRow(a, meta) {
    return {
      id: String(a.id).slice(0, 100),
      title: String(a.title || "").slice(0, 180),
      course: String(a.course || "").slice(0, 100),
      type: a.type,
      due: a.dueDate,
      status: statusOf(a, meta),
    };
  }

  /** Index row plus the teacher's instructions (capped). No links, urls or raw records. */
  function historyRow(a, meta) {
    const description = String(a.description || "");
    return {
      ...indexRow(a, meta),
      description: description.slice(0, DESCRIPTION_CAP),
      descriptionTruncated: description.length > DESCRIPTION_CAP,
      hasAttachments: Boolean(a.hasAttachments || a.links?.length),
    };
  }

  /**
   * Chat can study completed coursework without putting it back in the to-do
   * ranking. Keep an index plus a bounded set of relevant instructions; never
   * send raw portal records, resource URLs, or student/teacher identities.
   */
  FA.chatContextForBrain = function chatContextForBrain(snapshot, {
    assignments = [], ranked = [], messages = [], focus = null, meta = {},
  } = {}) {
    const doneMeta = meta || {};
    const brain = snapshot ? FA.snapshotForBrain(snapshot, { maxAssignments: 0 })
      : { classes: [], assignments: [], schedule: [], risks: [] };

    // Prefer the panel's latest fetch. A stored snapshot is useful when a
    // caller has no assignment list; it includes a separate finished bucket.
    const source = Array.isArray(assignments) && assignments.length
      ? assignments
      : [...(snapshot?.assignments || []), ...(snapshot?.finished || [])];
    const byId = new Map(source.filter((a) => a?.id).map((a) => [a.id, a]));
    if (focus?.id) byId.set(focus.id, focus);
    const all = [...byId.values()];

    const courses = [...new Set(all.map((a) => a.course))].map(wordsOf);
    const { textTerms, classTerms } = questionTerms(Array.isArray(messages) ? messages : [], focus, courses);
    const rankedIds = new Set((ranked || []).slice(0, RANKED_KEPT).map((a) => a.id));

    // Score every item against the question: the open assignment first, then
    // class matches (using the sticky class terms), then title words, then
    // words in the instructions.
    const relevant = all.map((a) => {
      const courseWords = wordsOf(a.course);
      const titleWords = wordsOf(a.title);
      const descriptionWords = new Set(wordsOf(String(a.description || "").slice(0, DESCRIPTION_SCAN)));
      let score = a.id === focus?.id ? 10000 : 0;
      let inMatchedClass = false;
      for (const term of classTerms) {
        if (courseMatchesTerm(courseWords, term)) {
          score += 100;
          inMatchedClass = true;
        }
      }
      for (const term of textTerms) {
        if (titleWords.includes(term)) score += 20;
        if (descriptionWords.has(term)) score += 2;
      }
      return { a, score, inMatchedClass };
    }).sort((x, y) => y.score - x.score || (y.a.dueDate || "").localeCompare(x.a.dueDate || ""));

    // History: rows that carry instructions. One add helper enforces the cap,
    // so the order below IS the priority. The reference added 24 unrelated
    // past items before matched upcoming ones and dropped part of the class
    // the student asked about; matched items now come first.
    const selected = new Map();
    const add = (a) => {
      if (selected.size < HISTORY_CAP) selected.set(a.id, a);
    };
    const isPast = (a) => a.finished || doneMeta[a.id]?.done || (a.dueDate && new Date(a.dueDate).getTime() < Date.now());
    if (focus?.id) add(focus);
    for (const a of all) if (rankedIds.has(a.id)) add(a);          // impending work keeps its room
    for (const r of relevant) if (r.score > 0) add(r.a);            // a class question gets that whole class
    for (const r of relevant.filter(({ a }) => isPast(a)).slice(0, PREVIOUS_CAP)) add(r.a); // vague "help me study"
    for (const r of relevant) add(r.a);                             // fill what's left

    // Index: matched-class rows first so unrelated rows can never push them
    // out of the cap, then the rest by relevance and most recent due date.
    const indexOrder = [
      ...relevant.filter((r) => r.inMatchedClass),
      ...relevant.filter((r) => !r.inMatchedClass),
    ];
    const index = indexOrder.slice(0, INDEX_CAP).map(({ a }) => indexRow(a, doneMeta));
    const history = [...selected.values()].map((a) => historyRow(a, doneMeta));

    return {
      ...brain,
      assignmentHistory: history,
      assignmentIndex: index,
      assignmentCoverage: {
        schoolYear: snapshot?.student?.schoolYear || "current school year",
        total: all.length,
        indexed: index.length,
        detailed: history.length,
        omittedFromIndex: Math.max(0, all.length - index.length),
        snapshotBuiltAt: snapshot?.builtAt || null,
        partialData: Boolean(snapshot?.errors?.length),
      },
      now: new Date().toISOString(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
  };

  /**
   * Which classes is this chat question about? Same matching as the chat
   * context above, so the files we read are for the classes whose history the
   * coach already sees. The focused assignment is passed as null on purpose:
   * its own files are read separately, and opening one assignment must not
   * pull in its whole class.
   */
  FA.chatMatchedCourses = function chatMatchedCourses(courses, messages) {
    const names = [...new Set((courses || []).map((c) => String(c || "")).filter(Boolean))];
    const wordLists = names.map(wordsOf);
    // classTerms, not textTerms: a follow-up like "yes" keeps the class the student last named.
    const { classTerms } = questionTerms(Array.isArray(messages) ? messages : [], null, wordLists);
    return names.filter((course, i) => [...classTerms].some((term) => courseMatchesTerm(wordLists[i], term)));
  };
})();
