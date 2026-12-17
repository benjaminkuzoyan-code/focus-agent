/**
 * scripts/test-coursework.js - Tests for lib/coursework.js, the module that lets the
 * coach chat read the files attached to a class's assignments (Google Docs, Drive
 * PDFs) and send server-capped, privacy-stripped text plus per-file outcomes.
 * Plain node, no dependencies.
 *
 * Run all:          node scripts/test-coursework.js
 * Run one group:    node scripts/test-coursework.js tracer   (or: expand)
 *   Any argument filters cases whose name starts with it.
 *
 * "tracer" cases cover the end-to-end text path (match a class, list attached
 * files through the portal, read docs/PDFs, caps, solution-set rule, privacy,
 * permission gate, payload, wiring). "expand" cases cover the per-file cache,
 * free MathML, capped by-eye scans and the permission button.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const GROUP = process.argv[2] || "";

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
  require(path.join(ROOT, ...file));
}
// lib/coursework.js is the thing under test: a missing file is a failing case, not a crash.
let loadError = "";
try {
  require(path.join(ROOT, "lib", "coursework.js"));
} catch (e) {
  loadError = e.message;
}

/* ----------------------------- harness ---------------------------- */

const results = [];
let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed += 1;
  results.push(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
};
const cases = [];
const defineCase = (name, fn) => cases.push({ name, fn });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const same = (a, b) => {
  try {
    assert.deepStrictEqual(a, b);
    return true;
  } catch {
    return false;
  }
};
const readSrc = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
// Source of one function: from its opening line to the first closing line ("}" at column 0 by default).
function sliceFn(src, opening, closing = "\n}\n") {
  const at = src.indexOf(opening);
  if (at < 0) return "";
  const end = src.indexOf(closing, at);
  return src.slice(at, end < 0 ? src.length : end + closing.length);
}

/* ---------------------------- fixtures ---------------------------- */

const NOW = Date.parse("2026-12-13T12:00:00Z");
const DAY = 86400000;
const dueIn = (days) => new Date(NOW + days * DAY).toISOString();

const STUDENT = "Jordan Testwell";
const TEACHER = "Ada Teacherson";
const TEACHER_EMAIL = "ada.teacherson@lakeview.example.test";
const PRECALC = "Advanced Algebra and Pre-Calculus - 1";
const CHEM = "Chemistry Honors";
const NOTES_URL = "https://notes.example.test/review";

let idCounter = 0;
// Google ids are 20+ chars of [A-Za-z0-9_-]; the tag makes them easy to spot in a failing payload.
const gid = (tag) => `${tag}${String(++idCounter).padStart(4, "0")}abcdefghijklmnop`;

const worlds = [];
function newWorld() {
  const w = {
    items: [], portal: new Map(), docs: new Map(), pdfs: new Map(), exports: new Map(),
    portalThrows: new Set(), ids: [], openSolutionIds: new Set(), aid: 5000,
  };
  worlds.push(w);
  return w;
}

// One normalized Blackbaud-shaped assignment plus the fake files behind its links.
// Finished (past) work keeps only a description link; its attached files come from the fake portal.
function addItem(w, { course = PRECALC, title, days, files = [], portalFails = false }) {
  w.aid += 1;
  const aid = w.aid;
  const finished = days < 0;
  const attached = [];
  for (const f of files) {
    const tag = { doc: "DOC", pdf: "PDF", sheet: "SHT", form: "FRM" }[f.type];
    const id = gid(tag);
    const label = typeof f.label === "function" ? f.label(id) : f.label;
    w.ids.push(id);
    if (f.type === "doc") {
      w.docs.set(id, {
        title: f.title ?? label,
        // Not built from the label: a URL label must not leak into the doc text by accident.
        text: f.text ?? `Problem set ${idCounter}: solve x squared equals four.`,
        images: f.images || 0,
        imageAlts: f.imageAlts || [],
        error: typeof f.error === "function" ? f.error(id) : f.error,
      });
      attached.push({ url: `https://docs.google.com/document/d/${id}/edit`, text: label, attached: true });
      if (f.exportPages) {
        w.exports.set(id, { text: "", pages: f.exportPages, pageChars: f.exportChars || Array(f.exportPages).fill(600) });
      }
    } else if (f.type === "pdf") {
      w.pdfs.set(id, {
        text: f.text ?? `PDF problem set ${idCounter}.`,
        pages: f.pages ?? 2,
        pageChars: f.pageChars ?? [400, 400],
        error: f.error,
      });
      attached.push({ url: `https://drive.google.com/file/d/${id}/view`, text: label, attached: true });
    } else if (f.type === "sheet") {
      attached.push({ url: `https://docs.google.com/spreadsheets/d/${id}/edit`, text: label, attached: true });
    } else {
      attached.push({ url: `https://docs.google.com/forms/d/e/1FAIpQLSf${id}/viewform`, text: label, attached: true });
    }
    if (/solution|answer[\s-]?key/i.test(label) && !finished) w.openSolutionIds.add(id);
  }
  const item = {
    id: `a${aid}`,
    title,
    course,
    type: "homework",
    dueDate: dueIn(days),
    description: "",
    links: finished ? [{ url: NOTES_URL, text: "Class notes" }] : attached,
    url: `https://lakeview.myschoolapp.com/app/student#assignmentdetail/${aid}`,
    raw: { student: STUDENT, teacher: TEACHER, teacherEmail: TEACHER_EMAIL, assignment_id: aid },
    finished,
    status: finished ? 4 : -1,
    source: "blackbaud",
    hasAttachments: attached.length > 0,
  };
  if (finished) w.portal.set(String(aid), attached);
  if (portalFails) w.portalThrows.add(String(aid));
  w.items.push(item);
  return item;
}

// 30 precalc assignments (6..35): 20 past and finished, 10 open, plus 6 chemistry labs.
// Open work is dated 6+ days out so the 4 most relevant items are all past work whose
// attached files must come from the portal (that is what makes 4-at-a-time visible).
function mainWorld() {
  const w = newWorld();
  for (let n = 6; n <= 35; n++) {
    const days = n <= 25 ? -(26 - n) : n - 20;
    const problem = { type: "doc", label: `Assignment ${n}` };
    const solution = { type: "doc", label: `Assignment ${n} Solution Set` };
    const files = [problem, solution];
    if (n === 25) problem.text = "1. Solve the equation. ".repeat(400); // 9200 chars
    if (n === 24) problem.label = (id) => `https://docs.google.com/document/d/${id}/edit`;
    if (n === 23) problem.error = (id) => new Error(`failed to fetch https://docs.google.com/document/d/${id}/edit`);
    if (n === 21) files.push({ type: "pdf", label: "Assignment 21 Solution Set" });
    if (n === 20) files.push({ type: "form", label: "Quiz form" });
    if (n === 19) files.push({ type: "sheet", label: "Data sheet" });
    addItem(w, { title: `Assignment ${n}`, days, files, portalFails: n === 22 });
  }
  const labDays = [-3, -4, -5, 2, 3, 4];
  labDays.forEach((days, i) => addItem(w, { course: CHEM, title: `Lab ${i + 1}`, days, files: [{ type: "doc", label: `Lab ${i + 1}` }] }));
  return w;
}

/* ------------------------------ fakes ----------------------------- */

const idOfDocUrl = (url) => (String(url).match(/\/document\/d\/([\w-]+)/) || [])[1];
const idOfDriveUrl = (url) => (String(url).match(/[?&]id=([\w-]+)/) || [])[1];

// Dependencies for create(): plain async functions that record what they were asked.
function makeEnv(w, { permission = true, clock = { t: NOW }, gate = null, timeoutMs, hang = false } = {}) {
  const calls = { portal: [], docs: [], pdfs: [], renders: [], pages: [], perm: 0, gets: 0, sets: 0, reading: [] };
  const peak = { portal: 0, read: 0 };
  let activePortal = 0;
  let activeRead = 0;
  const store = new Map();
  const storage = {
    async get(keys) {
      calls.gets += 1;
      const out = {};
      for (const k of [].concat(keys)) if (store.has(k)) out[k] = JSON.parse(JSON.stringify(store.get(k)));
      return out;
    },
    async set(obj) {
      calls.sets += 1;
      for (const [k, v] of Object.entries(obj)) store.set(k, JSON.parse(JSON.stringify(v)));
    },
    async remove(keys) {
      for (const k of [].concat(keys)) store.delete(k);
    },
  };
  const reading = async (fn) => {
    activeRead += 1;
    peak.read = Math.max(peak.read, activeRead);
    try {
      await sleep(5);
      return await fn();
    } finally {
      activeRead -= 1;
    }
  };
  const bytes = () => new Uint8Array([37, 80, 68, 70]);
  const deps = {
    async fetchAttachedLinks(id) {
      calls.portal.push(String(id));
      activePortal += 1;
      peak.portal = Math.max(peak.portal, activePortal);
      await sleep(5);
      activePortal -= 1;
      if (w.portalThrows.has(String(id))) throw new Error("portal down");
      return (w.portal.get(String(id)) || []).map((l) => ({ ...l }));
    },
    readDoc(url) {
      calls.docs.push(url);
      if (hang) return new Promise(() => {});
      return reading(async () => {
        const id = idOfDocUrl(url);
        const d = w.docs.get(id);
        if (!d) throw new Error("no such doc");
        if (d.error) throw d.error;
        return { id, title: d.title, text: d.text, images: d.images, imageAlts: d.imageAlts };
      });
    },
    pdfText(url) {
      calls.pdfs.push(url);
      return reading(async () => {
        const isExport = /\/document\/d\/[\w-]+\/export\?format=pdf$/.test(url);
        const id = isExport ? idOfDocUrl(url) : idOfDriveUrl(url);
        const p = isExport ? w.exports.get(id) : w.pdfs.get(id);
        if (!p) throw new Error("no such pdf");
        if (p.error) throw p.error;
        return { text: p.text, pages: p.pages, pageChars: p.pageChars, truncated: false, bytes: bytes() };
      });
    },
    async renderPages(_bytes, pages) {
      calls.renders.push(pages);
      return pages.map((n) => ({ page: n, dataUrl: `data:image/jpeg;base64,P${n}` }));
    },
    async readPage(assignment, dataUrl, opts) {
      calls.pages.push({ assignment: assignment.title, page: opts.page, title: opts.title, of: opts.pages });
      if (gate) await gate.promise;
      return { text: `BYEYE-${opts.title}-p${opts.page}`, figures: [], blank: false, fromClaude: true };
    },
    storage,
    async hasPermission() {
      calls.perm += 1;
      if (permission === "throw") throw new Error("permissions api failed");
      return permission;
    },
    now: () => clock.t,
  };
  if (timeoutMs) deps.timeoutMs = timeoutMs;
  return { deps, calls, peak, store, clock };
}

const messagesOf = (text) => [{ role: "user", text }];
const courseNamesOf = (w) => [...new Set(w.items.map((a) => a.course))];
function makeAsk(w, env, reader) {
  return (text, { focus = null, matched } = {}) =>
    reader.forQuestion({
      assignments: w.items,
      matchedCourses: matched || FA.chatMatchedCourses(courseNamesOf(w), messagesOf(text)),
      focus,
      messages: messagesOf(text),
      onReading: (line) => env.calls.reading.push(line),
    });
}
const FILE_KEYS = ["assignment", "course", "kind", "text", "title", "truncated"];
const REASON_OPEN_SOLUTION = "solution set for open work, not read";
const REASON_OVER_LIMIT = "over the 24-file limit, not read this time";
const REASON_OVER_TOTAL = "over the 60000-character total, not sent this time";
const REASON_LISTING = "attached files couldn't be listed; open your school portal tab";
const REASON_MATH_PERMISSION = "math images not read: needs permission";
const sumText = (files) => files.reduce((n, f) => n + f.text.length, 0);
const reasonsOf = (r) => r.report.files.map((e) => e.reason);

/* ----------------------------- TRACER ----------------------------- */

defineCase("tracer module loads", () => {
  check("tracer: lib/coursework.js loads and defines FA.coursework", !loadError && typeof FA.coursework?.create === "function", loadError);
  check("tracer: FA.coursework.LIMITS has the server caps", same({ files: FA.coursework?.LIMITS?.files, perFile: FA.coursework?.LIMITS?.perFile, total: FA.coursework?.LIMITS?.total, batch: FA.coursework?.LIMITS?.batch, scans: FA.coursework?.LIMITS?.scans }, { files: 24, perFile: 5000, total: 60000, batch: 4, scans: 10 }));
});

defineCase("tracer classify", () => {
  const c = (url, extra = {}) => FA.coursework.classifyLink({ url, text: "x", ...extra });
  const ID = "A1b2C3d4E5f6G7h8I9j0_-";
  check("tracer classify: docs /edit", same(c(`https://docs.google.com/document/d/${ID}/edit`), { kind: "gdoc", id: ID }));
  check("tracer classify: docs /u/0/d/", same(c(`https://docs.google.com/document/u/0/d/${ID}/edit`), { kind: "gdoc", id: ID }));
  check("tracer classify: drive /file/d/ID/view", same(c(`https://drive.google.com/file/d/${ID}/view`), { kind: "pdf", id: ID }));
  check("tracer classify: drive /open?id=", same(c(`https://drive.google.com/open?id=${ID}`), { kind: "pdf", id: ID }));
  const skips = {
    [`https://docs.google.com/forms/d/e/${ID}/viewform`]: "Google Form, not read",
    [`https://docs.google.com/spreadsheets/d/${ID}/edit`]: "Google Sheet, not read",
    [`https://docs.google.com/presentation/d/${ID}/edit`]: "Google Slides, not read",
    [`https://drive.google.com/drive/folders/${ID}`]: "Drive folder, not read",
    "https://www.youtube.com/watch?v=abc": "video, not read",
    "https://youtu.be/abc": "video, not read",
    "https://lakeview.myschoolapp.com/ftpimages/12/download/x.pdf": "portal file, not read",
    "https://app.blackbaud.com/x": "portal file, not read",
    "https://example.org/page": "website, not read",
    [`https://docs.google.com.evil.test/document/d/${ID}/edit`]: "website, not read",
    [`https://evil.test/?u=https://docs.google.com/document/d/${ID}/edit`]: "website, not read",
    [`http://docs.google.com/document/d/${ID}/edit`]: "unsupported link, not read",
    "javascript:alert(1)": "unsupported link, not read",
    "garbage": "unsupported link, not read",
    "https://docs.google.com/document/d/short/edit": "unsupported link, not read",
    "https://drive.google.com/file/d/short/view": "unsupported link, not read",
  };
  for (const [url, reason] of Object.entries(skips)) {
    const got = c(url);
    check(`tracer classify: ${url.slice(0, 60)}`, got.kind === "skip" && got.reason === reason, JSON.stringify(got));
  }
  const dl = c(`https://docs.google.com/document/d/${ID}/edit`, { download: true });
  check("tracer classify: download:true is a portal file", dl.kind === "skip" && dl.reason === "portal file, not read");
  const s = FA.coursework.isSolutionSet;
  check("tracer isSolutionSet: matches solution set, answer key, Answer-Key", s("Assignment 33 Solution Set") && s("answer key") && s("Answer-Key"));
  check("tracer isSolutionSet: plain title is not one", !s("Assignment 33"));
});

defineCase("tracer match", () => {
  const names = [PRECALC, CHEM];
  const m = (text) => FA.chatMatchedCourses(names, messagesOf(text));
  check("tracer match: precalc", same(m("pull up all my precalc assignments"), [PRECALC]));
  check("tracer match: vague study", same(m("help me study tonight"), []));
  check("tracer match: two classes", same(m("quiz me on precalc and chem").sort(), [CHEM, PRECALC].sort()));
  check("tracer match: math review", same(m("math review"), [PRECALC]));
  check("tracer match: coach messages ignored", same(FA.chatMatchedCourses(names, [{ role: "coach", text: "precalc chem" }]), []));
});

defineCase("tracer vague", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("help me study tonight");
  const c = env.calls;
  check("tracer vague: empty result", same(r, { files: [], report: null, needsPermission: false }));
  check("tracer vague: no dep was called", c.portal.length + c.docs.length + c.pdfs.length + c.perm + c.gets + c.sets + c.reading.length === 0);
});

defineCase("tracer precalc", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("drill me on precalc");
  const finishedCount = w.items.filter((a) => a.finished && a.course === PRECALC).length;
  check("tracer precalc: 1 to 24 files", r.files.length >= 1 && r.files.length <= 24, String(r.files.length));
  check("tracer precalc: exactly the six server keys per file", r.files.every((f) => same(Object.keys(f).sort(), FILE_KEYS)));
  check("tracer precalc: every text at most 5000 chars", r.files.every((f) => f.text.length <= 5000));
  const big = r.files.find((f) => f.assignment === "Assignment 25" && f.title === "Assignment 25");
  check("tracer precalc: the 9200-char doc is sent cut and flagged", Boolean(big) && big.truncated === true && big.text.length === 5000);
  check("tracer precalc: total at most 60000", sumText(r.files) <= 60000, String(sumText(r.files)));
  check("tracer precalc: portal listing ran exactly 4 at a time", env.peak.portal === 4, String(env.peak.portal));
  check("tracer precalc: file reads ran at most 4 at a time", env.peak.read >= 2 && env.peak.read <= 4, String(env.peak.read));
  const finishedIds = new Set(w.items.filter((a) => a.finished).map((a) => String(a.raw.assignment_id)));
  check("tracer precalc: portal asked only for finished items", env.calls.portal.every((id) => finishedIds.has(id)));
  check("tracer precalc: portal asked fewer times than finished items (no bulk fetch)", env.calls.portal.length > 0 && env.calls.portal.length < finishedCount, `${env.calls.portal.length} of ${finishedCount}`);
  check("tracer precalc: over-limit files are reported", reasonsOf(r).includes(REASON_OVER_LIMIT));
  check("tracer precalc: report has at most 60 entries", r.report.files.length <= 60, String(r.report.files.length));
  check("tracer precalc: report names the class and counts", same(r.report.classes, [PRECALC]) && r.report.counts.sent === r.files.length);
  check("tracer precalc: onReading once with the class line", same(env.calls.reading, ["Reading your Advanced Algebra and Pre-Calculus files…"]), JSON.stringify(env.calls.reading));
});

defineCase("tracer solution rule", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("drill me on precalc");
  const asked = [...env.calls.docs.map(idOfDocUrl), ...env.calls.pdfs.map(idOfDriveUrl)];
  check("tracer solution: no open-work solution id was ever fetched", w.openSolutionIds.size >= 3 && asked.every((id) => !w.openSolutionIds.has(id)));
  check("tracer solution: open-work solution sets are reported", reasonsOf(r).filter((x) => x === REASON_OPEN_SOLUTION).length >= 3);
  check("tracer solution: a past-due solution doc is sent", r.files.some((f) => f.title === "Assignment 25 Solution Set"));

  // A doc whose own title is "Answer Key" is dropped for open work, kept for past work.
  const m = newWorld();
  addItem(m, { title: "Assignment 40", days: 3, files: [{ type: "doc", label: "Assignment 40", title: "Answer Key" }] });
  addItem(m, { title: "Assignment 39", days: -3, files: [{ type: "doc", label: "Assignment 39", title: "Answer Key" }] });
  const menv = makeEnv(m);
  const mr = await makeAsk(m, menv, FA.coursework.create(menv.deps))("review precalc");
  check("tracer solution: open 'Answer Key' doc is dropped and reported", !mr.files.some((f) => f.assignment === "Assignment 40") && mr.report.files.some((e) => e.assignment === "Assignment 40" && e.reason === REASON_OPEN_SOLUTION));
  check("tracer solution: past-due 'Answer Key' doc is sent", mr.files.some((f) => f.assignment === "Assignment 39"));
});

defineCase("tracer number", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc assignment 33");
  check("tracer number: a file from Assignment 33 comes first", r.files[0]?.assignment === "Assignment 33", r.files[0]?.assignment);
});

defineCase("tracer two classes", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("quiz me on precalc and chem");
  check("tracer two classes: files from both courses", r.files.some((f) => f.course === PRECALC) && r.files.some((f) => f.course === CHEM));
  check("tracer two classes: at most 24 total", r.files.length <= 24, String(r.files.length));
  check("tracer two classes: line says class files", same(env.calls.reading, ["Reading your class files…"]));
});

defineCase("tracer focus", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const focus = w.items.find((a) => a.title === "Lab 5");
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("what do I do first", { focus });
  check("tracer focus: only the focused assignment's files", r.files.length >= 1 && r.files.every((f) => f.assignment === "Lab 5"), JSON.stringify(r.files.map((f) => f.assignment)));
  check("tracer focus: line says this assignment", same(env.calls.reading, ["Reading this assignment's files…"]), JSON.stringify(env.calls.reading));
});

defineCase("tracer permission", async () => {
  const w = mainWorld();
  const off = makeEnv(w, { permission: false });
  const r1 = await makeAsk(w, off, FA.coursework.create(off.deps))("drill me on precalc");
  check("tracer permission: no pdf fetch without permission", off.calls.pdfs.length === 0);
  check("tracer permission: the Drive file is reported needs permission", r1.report.files.some((e) => e.kind === "pdf" && e.reason === "needs permission"));
  check("tracer permission: needsPermission is true and doc text still flows", r1.needsPermission === true && r1.files.some((f) => f.kind === "gdoc"));
  const on = makeEnv(w, { permission: true });
  const r2 = await makeAsk(w, on, FA.coursework.create(on.deps))("drill me on precalc");
  check("tracer permission: with permission the pdf is read and sent", on.calls.pdfs.length > 0 && r2.files.some((f) => f.kind === "pdf") && r2.needsPermission === false);
  const bad = makeEnv(w, { permission: "throw" });
  const r3 = await makeAsk(w, bad, FA.coursework.create(bad.deps))("drill me on precalc");
  check("tracer permission: a failing permission check counts as no", bad.calls.pdfs.length === 0 && r3.needsPermission === true);
});

defineCase("tracer honest failure and privacy", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc");
  const failedEntry = r.report.files.find((e) => e.assignment === "Assignment 23" && e.title === "Assignment 23");
  check("tracer failure: throwing doc is failed with the fixed reason", failedEntry?.outcome === "failed" && failedEntry?.reason === "couldn't open the file", JSON.stringify(failedEntry));
  check("tracer failure: throwing doc is not in files", !r.files.some((f) => f.assignment === "Assignment 23" && f.title === "Assignment 23"));
  check("tracer failure: portal error gives the listing reason", r.report.files.some((e) => e.assignment === "Assignment 22" && e.reason === REASON_LISTING));
  const json = JSON.stringify({ files: r.files, report: r.report });
  const secrets = ["http", "docs.google", "drive.google", "myschoolapp", "notes.example", STUDENT, "Testwell", TEACHER, "Teacherson", TEACHER_EMAIL, "lakeview", ...w.ids];
  const leaked = secrets.filter((s) => json.includes(s));
  check("tracer privacy: no urls, hosts, ids, names or emails in the payload", leaked.length === 0, leaked.join(", "));
  check("tracer privacy: URL-like label gets a neutral title", r.files.some((f) => f.assignment === "Assignment 24" && /^Google Doc \d+$/.test(f.title)));
  const docOk = env.calls.docs.every((u) => /^https:\/\/docs\.google\.com\/document\/d\/[\w-]{20,}\/edit$/.test(u));
  const pdfOk = env.calls.pdfs.every((u) => /^https:\/\/drive\.google\.com\/uc\?export=download&id=[\w-]{20,}$/.test(u) || /^https:\/\/docs\.google\.com\/document\/d\/[\w-]{20,}\/export\?format=pdf$/.test(u));
  check("tracer privacy: every fetch URL is rebuilt from a validated id", env.calls.docs.length > 0 && docOk && pdfOk);
});

defineCase("tracer total budget", async () => {
  const w = newWorld();
  for (let n = 1; n <= 24; n++) addItem(w, { title: `Set ${n}`, days: n, files: [{ type: "doc", label: `Set ${n}`, text: "y".repeat(9000) }] });
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc");
  check("tracer total: summed text at most 60000", sumText(r.files) <= 60000 && sumText(r.files) >= 55000, String(sumText(r.files)));
  check("tracer total: files past the budget are reported", reasonsOf(r).includes(REASON_OVER_TOTAL));
  check("tracer total: per file at most 5000", r.files.every((f) => f.text.length <= 5000));
});

defineCase("tracer timeout", async () => {
  const w = newWorld();
  addItem(w, { title: "Set 1", days: 2, files: [{ type: "doc", label: "Set 1" }] });
  const env = makeEnv(w, { timeoutMs: 30, hang: true });
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc");
  check("tracer timeout: slow file is reported, not sent", r.files.length === 0 && reasonsOf(r).includes("took too long; will try again next message"), JSON.stringify(r.report?.files));
});

defineCase("tracer e2e payload", async () => {
  const w = mainWorld();
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc");
  const brain = { ...FA.chatContextForBrain(null, { assignments: w.items, ranked: [], messages: messagesOf("drill me on precalc") }), courseworkFiles: r.files, courseworkRead: r.report };
  lastBody = null;
  await new FA.ClaudeCoach().chat(messagesOf("drill me on precalc"), { ranked: [], brain });
  const sent = lastBody?.payload?.context;
  check("tracer e2e: courseworkFiles reaches payload.context with the same count", Array.isArray(sent?.courseworkFiles) && sent.courseworkFiles.length === r.files.length && r.files.length > 0);
  check("tracer e2e: courseworkRead reaches payload.context", sent?.courseworkRead?.counts?.sent === r.files.length);
});

defineCase("tracer adapter", async () => {
  globalThis.location = { origin: "https://lakeview.myschoolapp.com", hostname: "lakeview.myschoolapp.com", href: "https://lakeview.myschoolapp.com/app" };
  require(path.join(ROOT, "adapters", "blackbaud.js"));
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    seen.push({ url, credentials: init?.credentials });
    return { ok: true, json: async () => ({ LinkItems: [{ Url: "https://docs.google.com/document/d/AAAAAAAAAAAAAAAAAAAAAA/edit", ShortDescription: "Assignment 9" }] }) };
  };
  try {
    const fn = FA.adapters?.blackbaud?.fetchAttachedLinks;
    check("tracer adapter: fetchAttachedLinks is exported", typeof fn === "function");
    const links = await fn("12345");
    check("tracer adapter: requests the assignment2 read path with cookies", seen.length === 1 && seen[0].url === "/api/assignment2/read/12345/?format=json&personaId=2" && seen[0].credentials === "include", JSON.stringify(seen));
    check("tracer adapter: maps LinkItems to { url, text, attached }", same(links, [{ url: "https://docs.google.com/document/d/AAAAAAAAAAAAAAAAAAAAAA/edit", text: "Assignment 9", attached: true }]), JSON.stringify(links));
  } finally {
    globalThis.fetch = realFetch;
  }
});

defineCase("tracer wiring", () => {
  check("tracer wiring: GOOGLE_FILE_ORIGINS is the three Google file origins", same([...(FA.coursework?.GOOGLE_FILE_ORIGINS || [])], ["https://drive.google.com/*", "https://drive.usercontent.google.com/*", "https://*.googleusercontent.com/*"]));
  check("tracer wiring: package.json runs this suite", readSrc("package.json").includes("node scripts/test-coursework.js"));
  const html = readSrc("sidepanel", "panel.html");
  const cw = html.indexOf("../lib/coursework.js");
  check("tracer wiring: panel.html loads coursework.js before panel.js", cw > 0 && cw < html.indexOf("panel.js"));
  const content = readSrc("content.js");
  check("tracer wiring: content.js answers GET_ATTACHED_LINKS for blackbaud and digit ids only", content.includes("GET_ATTACHED_LINKS") && /\\d\{1,12\}/.test(content) && /name\s*[!=]==\s*"blackbaud"/.test(content));
  const panel = readSrc("sidepanel", "panel.js");
  const noComments = panel.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  check("tracer wiring: exactly one FA.coursework.create( in panel.js", noComments.split("FA.coursework.create(").length - 1 === 1);
  const brain = sliceFn(panel, "async function chatBrain(");
  check("tracer wiring: chatBrain uses matched courses, both keys and the coachBrain guard", ["FA.chatMatchedCourses(", "courseworkFiles", "courseworkRead", "FA.coachBrain"].every((s) => brain.includes(s)));
  const brainLineBefore = (marker) => {
    const at = panel.indexOf(marker);
    const start = at < 0 ? -1 : panel.lastIndexOf("brain:", at);
    return start < 0 ? "" : panel.slice(start, panel.indexOf("\n", start));
  };
  check("tracer wiring: work chat passes the work typing element", brainLineBefore("FA.coach.chat(current.thread").includes('chatBrain(current.thread, current.assignment, $("work-typing"))'));
  check("tracer wiring: general chat passes typing", brainLineBefore("FA.coach.chat(chatHistory").includes("chatBrain(chatHistory, null, typing)"));
});

defineCase("tracer chatBrain behavior", async () => {
  const panel = readSrc("sidepanel", "panel.js");
  const body = sliceFn(panel, "async function chatBrain(");
  const factory = new Function("FA", "snapshot", "assignments", "ranked", "courseworkReaderFor", "console", `let googleFilesNeeded = false;\n${body}\nreturn { chatBrain, needed: () => googleFilesNeeded };`);
  const mkFA = (brain) => ({
    coachBrain: brain,
    store: { getMeta: async () => ({}) },
    chatContextForBrain: () => ({ marker: "context" }),
    chatMatchedCourses: () => ["Precalc"],
  });
  const typingEl = () => ({ innerHTML: "DOTS", set textContent(v) { this.innerHTML = v; } });
  const assignmentsList = [{ id: "a1", course: "Precalc" }];
  const quiet = { warn() {} };

  let created = 0;
  const simple = factory(mkFA("simple"), null, assignmentsList, [], () => { created += 1; return {}; }, quiet);
  const plain = await simple.chatBrain(messagesOf("precalc"), null, typingEl());
  check("tracer chatBrain: without a coach code it reads nothing", same(plain, { marker: "context" }) && created === 0);

  const lines = [];
  const reader = { forQuestion: async ({ onReading }) => { onReading("Reading your Precalc files…"); lines.push("called"); return { files: [{ text: "x" }], report: { counts: {} }, needsPermission: true }; } };
  const el = typingEl();
  const on = factory(mkFA("claude"), null, assignmentsList, [], () => reader, quiet);
  const out = await on.chatBrain(messagesOf("precalc"), null, el);
  check("tracer chatBrain: adds courseworkFiles and courseworkRead", out.marker === "context" && out.courseworkFiles?.length === 1 && out.courseworkRead && "counts" in out.courseworkRead);
  check("tracer chatBrain: typing dots are restored and permission is remembered", el.innerHTML === "DOTS" && on.needed() === true);

  const nothing = factory(mkFA("claude"), null, assignmentsList, [], () => ({ forQuestion: async () => ({ files: [], report: null, needsPermission: false }) }), quiet);
  const vague = await nothing.chatBrain(messagesOf("hello"), null, null);
  check("tracer chatBrain: nothing matched adds no keys", same(vague, { marker: "context" }));

  const boom = factory(mkFA("claude"), null, assignmentsList, [], () => ({ forQuestion: async () => { throw new Error("kaput https://x.test"); } }), quiet);
  const broken = await boom.chatBrain(messagesOf("precalc"), null, typingEl());
  check("tracer chatBrain: a failure never throws and says so plainly", broken.courseworkRead?.error === "couldn't read class files this time" && !JSON.stringify(broken).includes("kaput"));
});

/* ----------------------------- EXPAND ----------------------------- */

defineCase("expand cache", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 5", days: 2, files: [{ type: "doc", label: "Assignment 5" }, { type: "pdf", label: "Packet 5" }] });
  addItem(w, { title: "Assignment 4", days: -2, files: [{ type: "doc", label: "Assignment 4" }] });
  addItem(w, { title: "Assignment 6", days: 4, files: [{ type: "doc", label: "Assignment 6" }] });
  const env = makeEnv(w);
  const ask = makeAsk(w, env, FA.coursework.create(env.deps));
  const r1 = await ask("drill me on precalc");
  const after1 = { docs: env.calls.docs.length, pdfs: env.calls.pdfs.length, portal: env.calls.portal.length };
  const readingAfter1 = env.calls.reading.length;
  const r2 = await ask("drill me on precalc");
  check("expand cache: first question read files", r1.files.length === 4 && after1.docs === 3 && after1.pdfs === 1 && after1.portal === 1, JSON.stringify(after1));
  check("expand cache: follow-up makes no new doc, pdf or portal call", env.calls.docs.length === after1.docs && env.calls.pdfs.length === after1.pdfs && env.calls.portal.length === after1.portal);
  check("expand cache: follow-up returns identical files", same(r2.files, r1.files));
  check("expand cache: follow-up does not announce reading", env.calls.reading.length === readingAfter1);
  check("expand cache: storage keys start with fa-cw:", env.store.size > 0 && [...env.store.keys()].every((k) => k.startsWith("fa-cw:")));
  env.clock.t += 8 * DAY;
  await ask("drill me on precalc");
  check("expand cache: entries older than 7 days are re-read", env.calls.docs.length > after1.docs);

  const t = newWorld();
  addItem(t, { title: "Assignment 1", days: 2, files: [{ type: "doc", label: "Assignment 1", error: new Error("network down") }] });
  const tenv = makeEnv(t);
  const task = makeAsk(t, tenv, FA.coursework.create(tenv.deps));
  await task("drill me on precalc");
  await task("drill me on precalc");
  check("expand cache: a doc that threw is tried again next question", tenv.calls.docs.length === 2);

  const p = newWorld();
  addItem(p, { title: "Assignment 1", days: 2, files: [{ type: "pdf", label: "Packet", error: new Error("that link returned a web page, not a PDF") }] });
  const penv = makeEnv(p);
  const pask = makeAsk(p, penv, FA.coursework.create(penv.deps));
  await pask("drill me on precalc");
  const pr = await pask("drill me on precalc");
  check("expand cache: 'not a PDF' is cached and not fetched again", penv.calls.pdfs.length === 1 && reasonsOf(pr).includes("not a PDF, not read"), `${penv.calls.pdfs.length} ${JSON.stringify(reasonsOf(pr))}`);
});

defineCase("expand mathml converter", () => {
  const m = FA.coursework?.mathmlToText;
  if (typeof m !== "function") return check("expand mathml: mathmlToText exists", false);
  check("expand mathml: msup", m("<math><msup><mi>x</mi><mn>2</mn></msup></math>") === "x^2");
  check("expand mathml: mfrac", m("<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>") === "(1)/(2)");
  check("expand mathml: msqrt", m("<math><msqrt><mi>x</mi><mo>+</mo><mn>1</mn></msqrt></math>") === "sqrt(x+1)");
  check("expand mathml: msub", m("<math><msub><mi>x</mi><mn>1</mn></msub></math>") === "x_1");
  check("expand mathml: multi-token exponent gets parentheses", m("<math><msup><mi>x</mi><mrow><mi>n</mi><mo>+</mo><mn>1</mn></mrow></msup></math>") === "x^(n+1)");
  check("expand mathml: TeX annotation wins", m('<math><semantics><mrow><mi>x</mi></mrow><annotation encoding="application/x-tex">\\frac{x}{2}</annotation></semantics></math>') === "\\frac{x}{2}");
  check("expand mathml: numeric entities", m("<math><mi>x</mi><mo>&#x2212;</mo><mn>3</mn></math>") === "x−3");
  check("expand mathml: JSON alt form", m('{"mathml":"<math><mi>y</mi><mo>=</mo><mn>2</mn></math>"}') === "y=2");
  check("expand mathml: bare <math> string", m("<math><mn>7</mn></math>") === "7");
  check("expand mathml: garbage gives empty text and never throws", ["", "hello", "{bad json", null, undefined, 42].every((g) => m(g) === ""));
  check("expand mathml: broken markup does not throw", typeof m("<math><mfrac><mi>x") === "string");
});

defineCase("expand mathml doc is free", async () => {
  const alts = ['{"mathml":"<math><msup><mi>x</mi><mn>2</mn></msup></math>"}', "<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>", '{"mathml":"<math><msqrt><mi>y</mi></msqrt></math>"}'];
  const w = newWorld();
  addItem(w, { title: "Assignment 8", days: 2, files: [{ type: "doc", label: "Assignment 8", text: "Simplify each expression.", images: 3, imageAlts: alts, exportPages: 2 }] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("drill me on precalc");
  await reader.scansIdle();
  const text = r.files[0]?.text || "";
  check("expand mathml doc: math is appended under the heading with image positions", text.includes("Math from the doc's images, in reading order") && text.includes("image 1: x^2") && text.includes("image 2: (1)/(2)") && text.includes("image 3: sqrt(y)"), text);
  check("expand mathml doc: no leading note when every image is covered", !text.startsWith("[note:"));
  check("expand mathml doc: no PDF export and no by-eye call", env.calls.pdfs.length === 0 && env.calls.pages.length === 0);
  check("expand mathml doc: outcome is plainly read", r.report.files[0]?.outcome === "read");
});

defineCase("expand scans", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 3", days: 3, files: [{ type: "doc", label: "Doc one", text: "Doc text.", images: 4, imageAlts: ["", "", "", ""], exportPages: 4 }] });
  addItem(w, { title: "Assignment 4", days: 4, files: [{ type: "pdf", label: "Pdf one", text: "Layer one.", pages: 7, pageChars: [500, 10, 10, 500, 10, 10, 10] }] });
  addItem(w, { title: "Assignment 5", days: 5, files: [{ type: "pdf", label: "Pdf two", text: "Layer two.", pages: 4, pageChars: [10, 500, 10, 10] }] });
  let release;
  const gate = { promise: new Promise((r) => { release = r; }) };
  const env = makeEnv(w, { gate });
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);

  const q1 = await ask("drill me on precalc");
  check("expand scans: text is sent right away while a scan is still blocked", q1.files.length === 3 && env.calls.pages.length < 10, `${q1.files.length} files, ${env.calls.pages.length} scans so far`);
  check("expand scans: the doc with unread images leads with a note", q1.files[0].text.startsWith("[note: 4 images in this file are not in the text yet]"), q1.files[0].text.slice(0, 80));
  release();
  await reader.scansIdle();
  check("expand scans: at most 10 readPage calls for one question", env.calls.pages.length === 10, String(env.calls.pages.length));
  check("expand scans: the most relevant file that needs a scan goes first", env.calls.pages[0]?.assignment === "Assignment 3", env.calls.pages[0]?.assignment);

  const q2 = await ask("drill me on precalc");
  check("expand scans: next message carries the by-eye text with a page marker", q2.files[0].text.includes("BYEYE-Doc one-p1") && /\[page 1 of 4, read by eye\]/.test(q2.files[0].text), q2.files[0].text.slice(0, 120));
  await reader.scansIdle();
  const q3 = await ask("drill me on precalc");
  await reader.scansIdle();
  const keys = env.calls.pages.map((p) => `${p.title}#${p.page}`);
  check("expand scans: total scans equal the pages that needed one (12)", env.calls.pages.length === 12, String(env.calls.pages.length));
  check("expand scans: no page was scanned twice", new Set(keys).size === keys.length, keys.join(","));
  check("expand scans: the last pdf's remaining pages joined the text", ["p1", "p3", "p4"].every((p) => q3.files[2].text.includes(`BYEYE-Pdf two-${p}`)), q3.files[2].text);
  check("expand scans: nothing is shown as pending once all pages are read", q3.report.files.every((e) => e.outcome === "read"), JSON.stringify(q3.report.files.map((e) => e.outcome)));
});

defineCase("expand scans no text layer", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 9", days: 2, files: [{ type: "pdf", label: "Scan", text: "", pages: 2, pageChars: [0, 0] }] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);
  const q1 = await ask("drill me on precalc");
  check("expand no-text: a PDF with no text layer is not sent yet and is pending", q1.files.length === 0 && q1.report.files.some((e) => e.kind === "pdf" && e.outcome === "pending"), JSON.stringify(q1.report.files));
  await reader.scansIdle();
  const q2 = await ask("drill me on precalc");
  check("expand no-text: next message has the by-eye text", q2.files.length === 1 && q2.files[0].text.includes("BYEYE-Scan-p1") && q2.files[0].text.includes("BYEYE-Scan-p2"), JSON.stringify(q2.files));
});

defineCase("expand no permission", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 7", days: 2, files: [
    { type: "doc", label: "Assignment 7", text: "Doc text.", images: 2, imageAlts: ["", ""], exportPages: 2 },
    { type: "pdf", label: "Packet 7", pages: 3, pageChars: [10, 10, 10], text: "" },
  ] });
  const env = makeEnv(w, { permission: false });
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("drill me on precalc");
  await reader.scansIdle();
  check("expand no-permission: no export, no Drive fetch, no by-eye call", env.calls.pdfs.length === 0 && env.calls.pages.length === 0 && env.calls.renders.length === 0);
  const docEntry = r.report.files.find((e) => e.kind === "gdoc");
  check("expand no-permission: doc is read_partly with the permission reason", docEntry?.outcome === "read_partly" && docEntry?.reason === REASON_MATH_PERMISSION, JSON.stringify(docEntry));
  check("expand no-permission: doc text still flows and needsPermission is set", r.files.length === 1 && r.needsPermission === true);
});

defineCase("expand scan export fails", async () => {
  // Teacher handouts often have download/export turned off: the by-eye read cannot start, and must not retry every question.
  const w = newWorld();
  addItem(w, { title: "Assignment 7", days: 2, files: [{ type: "doc", label: "Assignment 7", text: "Doc text.", images: 2, imageAlts: ["", ""] }] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);
  await ask("drill me on precalc");
  await reader.scansIdle();
  const exportTries = env.calls.pdfs.length;
  const q2 = await ask("drill me on precalc");
  await reader.scansIdle();
  check("expand export-fails: the export was tried once", exportTries === 1, String(exportTries));
  check("expand export-fails: the next question does not try again", env.calls.pdfs.length === 1 && env.calls.pages.length === 0);
  check("expand export-fails: doc text still flows with an honest reason", q2.files.length === 1 && q2.report.files[0].outcome === "read_partly" && q2.report.files[0].reason === "images not read: couldn't open the file as a PDF", JSON.stringify(q2.report.files[0]));
});

defineCase("expand follow-ups keep the class", () => {
  // After the rebase the chat context keeps the asked-about class across short follow-ups; the files must follow it.
  const user = (text) => ({ role: "user", text });
  const thread = [user("drill me on precalc"), { role: "coach", text: "Ready?" }, user("yes"), user("ok"), user("next one"), user("got it")];
  const matched = FA.chatMatchedCourses([PRECALC, CHEM], thread);
  check("expand follow-ups: the class named earlier is still matched", same(matched, [PRECALC]), JSON.stringify(matched));
  const switched = FA.chatMatchedCourses([PRECALC, CHEM], [...thread, user("ok now chemistry")]);
  check("expand follow-ups: a class named just now wins", same(switched, [CHEM]), JSON.stringify(switched));
});

defineCase("expand number needs a label", () => {
  // Found live: "I got t <= 2 for the domain" pulled Assignment 2 to the front and spent scans on it.
  const w = newWorld();
  const a2 = addItem(w, { title: "Assignment 2", days: -90, files: [{ type: "doc", label: "Assignment 2", text: "Old." }] });
  const a33 = addItem(w, { title: "Assignment 33", days: -6, files: [{ type: "doc", label: "Assignment 33", text: "New." }] });
  const pick = (text) => FA.coursework.pickAssignments(w.items, { matchedCourses: [PRECALC], messages: messagesOf(text), now: NOW }).map((a) => a.title);
  check("expand number: a bare number in an answer does not reorder", pick("precalc: I got t <= 2 for the domain")[0] === "Assignment 33", JSON.stringify(pick("precalc: I got t <= 2 for the domain")));
  check("expand number: 'assignment 2' still comes first", pick("drill me on precalc assignment 2")[0] === "Assignment 2");
  check("expand number: 'hw #2' and '#2' count too", pick("precalc hw #2")[0] === "Assignment 2" && pick("precalc #2 please")[0] === "Assignment 2");
});

// Found live on 2026-12-13: the precalc solution-set PDFs have a text layer whose
// font maps to the wrong letters, so the "text" is long but unreadable.
const GARBLED = "1DPHBBBBBBBBBBBB $$3& $VVLJQPHQW 33 )LQG WKH GRPDLQ DQG UDQJH RI WKH IXQFWLRQ D Վഈՠഉࡦ ՠ ɛࡠ ࡟ ഈՠ ࡠ ɘഉ ɚࡠ E Տഈաഉࡦ ɘɗ ա࡟ա ɘࡠ 'HWHUPLQH ZKHUH I LV LQFUHDVLQJ DQG GHFUHDVLQJ 8VH LQWHUYDO QRWDWLRQ ".repeat(3);

defineCase("expand garbled looksGarbled", () => {
  const g = FA.coursework.looksGarbled;
  check("expand garbled: the function is exported", typeof g === "function");
  if (typeof g !== "function") return;
  check("expand garbled: a wrong-letters text layer is garbled", g(GARBLED) === true);
  check("expand garbled: plain English is not", g("Find the domain and range of the function. Determine where f is increasing and decreasing. Use interval notation for every answer you give. ".repeat(2)) === false);
  check("expand garbled: accented languages are not", g("Completa las oraciones con la forma correcta del verbo. ¿Dónde está la biblioteca? Mañana iré al mercado con mi señora madre y mi tío. ".repeat(2)) === false);
  check("expand garbled: typed math is not", g("1. f(x) = x² − 4, find where √x ≤ 3 and θ = π/2. 2. Solve 3x + 12 = 0 and sketch the graph of y = |x + 1| for −5 ≤ x ≤ 5. Show all of your work. ".repeat(2)) === false);
  check("expand garbled: a short text is never judged", g("$VVLJQPHQW 33") === false);
});

defineCase("expand garbled pdf", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 9", days: -3, files: [{ type: "pdf", label: "Assignment 9 Solution Set", text: GARBLED, pages: 2, pageChars: [400, 380] }] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);
  const q1 = await ask("drill me on precalc");
  check("expand garbled: the unreadable text is never sent", q1.files.every((f) => !f.text.includes("VVLJQPHQW")), JSON.stringify(q1.files));
  check("expand garbled: the file waits for a by-eye read instead", q1.report.files.some((e) => e.kind === "pdf" && e.outcome === "pending"), JSON.stringify(q1.report.files));
  await reader.scansIdle();
  const q2 = await ask("drill me on precalc");
  check("expand garbled: every page was read by eye", env.calls.pages.length === 2, String(env.calls.pages.length));
  check("expand garbled: next message has the by-eye text only", q2.files.length === 1 && q2.files[0].text.includes("BYEYE-Assignment 9 Solution Set-p1") && !q2.files[0].text.includes("VVLJQPHQW"), JSON.stringify(q2.files));
});

/* ---- math on the first answer, and answer keys that can be misread ---- */

const KEY_NOTE_START = "[note: this answer key was read by eye and can be misread";

defineCase("expand key note", async () => {
  // Measured 2026-12-16: with a misread key and no warning, the coach told a correct student they were wrong 3 times in 5.
  const w = newWorld();
  addItem(w, { title: "Assignment 9", days: -3, files: [
    { type: "doc", label: "Assignment 9", text: "Doc text.", images: 1, imageAlts: [""], exportPages: 1 },
    { type: "pdf", label: "Assignment 9 Solution Set", text: "", pages: 2, pageChars: [0, 0] },
    { type: "pdf", label: "Assignment 9 Answer Key typed", text: "1. x = 2", pages: 1, pageChars: [400] },
  ] });
  const env = makeEnv(w);
  const ask = makeAsk(w, env, FA.coursework.create(env.deps));
  const r = await ask("quiz me on precalc assignment 9");
  const textOf = (title) => r.files.find((f) => f.title === title)?.text || "";
  check("expand key note: a key read by eye starts with the warning", textOf("Assignment 9 Solution Set").startsWith(KEY_NOTE_START), textOf("Assignment 9 Solution Set").slice(0, 90));
  check("expand key note: the warning says to trust the math", textOf("Assignment 9 Solution Set").includes("trust the math, not the key"));
  check("expand key note: the key's text still follows", textOf("Assignment 9 Solution Set").includes("BYEYE-Assignment 9 Solution Set-p1"));
  check("expand key note: the problem sheet has no key warning", textOf("Assignment 9").includes("BYEYE-") && !textOf("Assignment 9").includes(KEY_NOTE_START));
  check("expand key note: a key with a good text layer has no warning", textOf("Assignment 9 Answer Key typed") === "1. x = 2", textOf("Assignment 9 Answer Key typed"));
  check("expand key note: never over the per-file cap", r.files.every((f) => f.text.length <= 5000));
});

defineCase("expand named first answer", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 35", days: 2, files: [{ type: "doc", label: "Assignment 35", text: "Other.", images: 2, imageAlts: ["", ""], exportPages: 2 }] });
  addItem(w, { title: "Assignment 33", days: -6, files: [{ type: "doc", label: "Assignment 33", text: "Doc text.", images: 4, imageAlts: ["", "", "", ""], exportPages: 4 }] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  let active = 0;
  let peak = 0;
  const realRead = env.deps.readPage;
  env.deps.readPage = async (...args) => {
    active += 1;
    peak = Math.max(peak, active);
    await sleep(5);
    active -= 1;
    return realRead(...args);
  };
  const r = await makeAsk(w, env, reader)("drill me on precalc assignment 33");
  const named = r.files.find((f) => f.title === "Assignment 33");
  check("expand named: the FIRST answer already has every by-eye page", ["p1", "p2", "p3", "p4"].every((p) => named?.text.includes(`BYEYE-Assignment 33-${p}`)), named?.text);
  check("expand named: and its outcome is plainly read", r.report.files.find((f) => f.title === "Assignment 33")?.outcome === "read");
  check("expand named: pages are read together, at most 4 at a time", peak > 1 && peak <= 4, String(peak));
  check("expand named: the other assignment does not hold up the answer", r.report.files.find((f) => f.title === "Assignment 35")?.outcome === "read_partly");
  check("expand named: the status line names the assignment", env.calls.reading.includes("Reading Assignment 33 by eye…"), JSON.stringify(env.calls.reading));
  await reader.scansIdle();
  check("expand named: the other assignment is read in the background", env.calls.pages.filter((p) => p.title === "Assignment 35").length === 2);
});

defineCase("expand focus first answer", async () => {
  const w = newWorld();
  const open = addItem(w, { title: "Worksheet", days: 1, files: [{ type: "doc", label: "Worksheet", text: "Doc.", images: 1, imageAlts: [""], exportPages: 1 }] });
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("help me start", { focus: open, matched: [] });
  check("expand focus: an open assignment's pages are in the first answer", r.files[0]?.text.includes("BYEYE-Worksheet-p1"), r.files[0]?.text);
});

defineCase("expand named timeout", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 33", days: -6, files: [{ type: "doc", label: "Assignment 33", text: "Doc text.", images: 2, imageAlts: ["", ""], exportPages: 2 }] });
  let release;
  const gate = { promise: new Promise((r) => { release = r; }) };
  const env = makeEnv(w, { gate });
  env.deps.waitMs = 40;
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);
  const q1 = await ask("drill me on precalc assignment 33");
  check("expand named timeout: the answer goes out without the slow pages", q1.files[0]?.text.includes("Doc text.") && !q1.files[0]?.text.includes("BYEYE"), q1.files[0]?.text);
  check("expand named timeout: and says they are still being read", /reading by eye now/.test(q1.report.files[0]?.reason || ""), q1.report.files[0]?.reason);
  // A second question while the same pages are still being read must not pay for them again.
  const second = ask("drill me on precalc assignment 33");
  await sleep(10);
  release();
  const q2 = await second;
  await reader.scansIdle();
  check("expand named timeout: the next question gets the pages", q2.files[0]?.text.includes("BYEYE-Assignment 33-p2"), q2.files[0]?.text);
  check("expand named timeout: no page was read twice", env.calls.pages.length === 2, String(env.calls.pages.length));
});

defineCase("expand named read fails", async () => {
  const w = newWorld();
  addItem(w, { title: "Assignment 33", days: -6, files: [{ type: "doc", label: "Assignment 33", text: "Doc text.", images: 9, imageAlts: Array(9).fill(""), exportPages: 9 }] });
  addItem(w, { title: "Assignment 34", days: -5, files: [{ type: "doc", label: "Assignment 34", text: "Doc text.", images: 1, imageAlts: [""], exportPages: 1 }] });
  const env = makeEnv(w);
  let tries = 0;
  env.deps.readPage = async () => {
    tries += 1;
    return { text: "", figures: [], fromClaude: false, error: "coach is down" };
  };
  const reader = FA.coursework.create(env.deps);
  const r = await makeAsk(w, env, reader)("drill me on precalc assignment 33");
  await reader.scansIdle();
  check("expand named fails: a failed read stops new ones", tries <= 4, String(tries));
  check("expand named fails: the reason does not claim it is still reading", r.report.files[0]?.reason === "couldn't read the pages by eye this time", r.report.files[0]?.reason);
});

defineCase("expand prewarm overlap", async () => {
  // After "Allow" the panel starts reading on its own; a question typed meanwhile must not redo the work.
  const w = newWorld();
  addItem(w, { title: "Assignment 33", days: -6, files: [
    { type: "doc", label: "Assignment 33", text: "Doc text.", images: 3, imageAlts: ["", "", ""], exportPages: 3 },
    { type: "pdf", label: "Assignment 33 Solution Set", text: "", pages: 3, pageChars: [0, 0, 0] },
  ] });
  const env = makeEnv(w);
  const reader = FA.coursework.create(env.deps);
  const ask = makeAsk(w, env, reader);
  const [, r] = await Promise.all([ask("drill me on precalc assignment 33"), ask("drill me on precalc assignment 33")]);
  await reader.scansIdle();
  const keys = env.calls.pages.map((p) => `${p.title}#${p.page}`);
  check("expand prewarm: six pages, six reads", keys.length === 6 && new Set(keys).size === 6, keys.join(","));
  check("expand prewarm: each file was opened once", env.calls.docs.length === 1, String(env.calls.docs.length));
  check("expand prewarm: the overlapping question has both files in full", r.files.length === 2 && r.files.every((f) => f.text.includes("-p3")), JSON.stringify(r.files.map((f) => f.text)));
});

defineCase("expand hidden render and allow wiring", () => {
  const pdf = readSrc("lib", "pdftext.js");
  check("expand hidden render: pages render with the print intent", /page\.render\(\{[^}]*intent: "print"/.test(pdf));
  const offer = sliceFn(readSrc("sidepanel", "panel.js"), "function offerGoogleFiles(");
  check("expand allow: reading starts as soon as access is granted", /if \(granted\)[^\n]*readLastQuestionFiles\(/.test(offer), offer);
});

defineCase("expand titles", async () => {
  // The portal sends assignment titles with HTML entities in them.
  const w = newWorld();
  addItem(w, { title: "Assignment 26 &amp; 27&#160; Lab", days: -2, files: [{ type: "doc", label: "Assignment 27", text: "Doc text." }] });
  const env = makeEnv(w);
  const r = await makeAsk(w, env, FA.coursework.create(env.deps))("drill me on precalc");
  check("expand titles: entities are decoded in the file row", r.files[0]?.assignment === "Assignment 26 & 27 Lab", JSON.stringify(r.files[0]?.assignment));
  check("expand titles: and in the report row", r.report.files[0]?.assignment === "Assignment 26 & 27 Lab", JSON.stringify(r.report.files[0]?.assignment));
});

defineCase("expand wiring", () => {
  const google = readSrc("lib", "google.js");
  const parse = sliceFn(google, "  function parseMobileBasic(", "\n  }\n");
  check("expand wiring: parseMobileBasic returns images and imageAlts", /return \{[^}]*images[^}]*imageAlts[^}]*\}/.test(parse) || (parse.includes("imageAlts") && parse.includes("images")), parse.slice(-200));
  check("expand wiring: parseMobileBasic text and paragraphs code is unchanged", parse.includes('push(el.textContent, el.tagName.startsWith("H") ? "HEADING" : "NORMAL_TEXT")') && parse.includes("return { title, text, paragraphs") && parse.includes("paragraphs.push({ start: text.length, end: text.length + clean.length + 1, text: clean, style });"));
  const panel = readSrc("sidepanel", "panel.js");
  const offer = sliceFn(panel, "function offerGoogleFiles(");
  check("expand wiring: offerGoogleFiles has the button label and the origins", offer.includes("Allow reading Google files") && offer.includes("FA.coursework.GOOGLE_FILE_ORIGINS"));
  const req = offer.indexOf("chrome.permissions.request(");
  const firstAwait = offer.indexOf("await");
  check("expand wiring: the permission request starts before any await", req > 0 && (firstAwait < 0 || req < firstAwait), `request at ${req}, first await at ${firstAwait}`);
  check("expand wiring: sendWork and sendChat both offer the button", sliceFn(panel, "async function sendWork(").includes("offerGoogleFiles(") && sliceFn(panel, "async function sendChat(").includes("offerGoogleFiles("));
});

/* ----------------------------- runner ----------------------------- */

(async () => {
  const run = cases.filter((c) => c.name.startsWith(GROUP));
  for (const c of run) {
    try {
      await c.fn();
    } catch (e) {
      failed += 1;
      results.push(`✗ ${c.name} — threw: ${e.message}`);
    }
  }
  console.log(results.join("\n"));
  console.log(`\n${run.length} case group(s) run${GROUP ? ` (filter: ${GROUP})` : ""}`);
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();
