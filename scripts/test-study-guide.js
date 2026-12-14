/**
 * scripts/test-study-guide.js - Tests for lib/study-guide.js (building a
 * studyGuide request from a student's saved files, checking the coach's
 * reply, saving guides) and ClaudeCoach.studyGuide in lib/ai.js. Plain node,
 * no dependencies; fetch and chrome are stubbed, nothing touches a network.
 * Run: node scripts/test-study-guide.js
 *
 * Optional server contract check: set FA_LEARNING_PY to a copy of the
 * server's bridge/learning.py (and FA_PYTHON to a python 3.10+ binary when
 * the system python is older) to run the request and fixtures through the
 * real build_study_guide and _validate_study_guide.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const nodeCrypto = require("node:crypto");
const { spawnSync } = require("child_process");

globalThis.FA = {};
// ClaudeCoach reads its bridge settings from chrome.storage and posts with fetch.
let settingsReads = 0;
globalThis.chrome = {
  storage: { local: { get: async () => { settingsReads += 1; return { settings: { bridgeUrl: "https://coach.example.test", bridgeToken: "test-code" } }; } } },
};
let fetchImpl = async () => { throw new Error("fetch not stubbed"); };
const posted = [];
globalThis.fetch = async (url, init) => {
  posted.push({ url, body: init && init.body ? JSON.parse(init.body) : null, headers: (init && init.headers) || {} });
  return fetchImpl(url, init);
};
for (const file of [["adapters", "schema.js"], ["lib", "priority.js"], ["lib", "study-guide.js"], ["lib", "ai.js"]]) {
  try {
    require(path.join(__dirname, "..", ...file));
  } catch (e) {
    console.log(`  FAIL  load ${file.join("/")}  -- ${e.message}`);
  }
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push([name, !!ok]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : "  -- " + detail}`);
};
const SG = () => globalThis.FA.studyGuide;
const keys = (o) => Object.keys(o || {}).sort().join(",");
const cp = (s) => Array.from(s).length;
const subtle = globalThis.crypto.subtle;
let idSeq = 0;
const newId = (prefix) => `${prefix}-test-${++idSeq}`;

async function test(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(name, false, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e));
  }
}

/* ---------------------------- fixtures ---------------------------- */

const STUDENT_NAME = "Jordan Testwell";
const TEACHER_EMAIL = "ada.teacherson@lakeview.example.test";
const PORTAL_URL = "https://lakeview.myschoolapp.com/app/student#assignmentdetail/9001";
const FILE_URL = "https://drive.google.com/file/d/FAKEDRIVEID/view";
const RAW_ID = "900417";

const EMOJI_TEXT = "😀 Cells make ATP in the mitochondria. ATP stores energy for the cell to use later.";
const assignment = {
  id: `blackbaud-${RAW_ID}`,
  title: "Read chapter 3: cell energy",
  course: "Biology Honors",
  type: "reading",
  dueDate: new Date(Date.now() + 86400000).toISOString(),
  url: PORTAL_URL,
  raw: { student: STUDENT_NAME, teacherEmail: TEACHER_EMAIL, assignment_id: RAW_ID },
};
const files = [
  { id: "file-1", kind: "pdf", title: "Chapter 3 notes.pdf", url: FILE_URL, text: "   " + EMOJI_TEXT, chars: 90, addedAt: 1 },
  { id: "file 2/x", kind: "doc", title: "Worksheet", url: FILE_URL, text: "Glycolysis splits glucose into two pyruvate molecules.", chars: 55, addedAt: 2 },
];

function goodResult(sources) {
  const s = sources[0];
  const ref = { sourceId: s.sourceId, version: s.version, page: null, start: s.start + 2, end: s.start + 12 };
  return {
    title: "Cell energy",
    objectives: ["Explain what ATP does"],
    concepts: [
      {
        id: "c1",
        title: "ATP",
        explanation: "ATP is how cells store energy. 😀",
        workedExample: "Hypothetical: a phone battery stores charge for later.",
        recallQuestions: [{ question: "Where is ATP made?", answer: "In the mitochondria.", refs: [ref] }],
        refs: [ref],
        targetIds: [],
      },
    ],
    coverageGaps: ["Photosynthesis"],
  };
}
const clone = (o) => JSON.parse(JSON.stringify(o));

function rejects(fn, code) {
  try {
    fn();
    return false;
  } catch (e) {
    return code ? e.code === code : true;
  }
}

/* ------------------------------ cases ------------------------------ */

(async () => {
  await test("module loads", () => {
    check("FA.studyGuide is defined", !!SG());
    check("LIMITS match the plan", SG().LIMITS.maxSources === 8 && SG().LIMITS.maxTotalChars === 12000 && SG().LIMITS.perAssignment === 3 && SG().LIMITS.budgetBytes === 2000000);
    check("DEFAULT_PREFERENCES practiceFirst on", keys(SG().DEFAULT_PREFERENCES) === "detail,format,freeText,practiceFirst" && SG().DEFAULT_PREFERENCES.practiceFirst === true);
  });

  await test("usableFiles", () => {
    const list = [
      { id: "a", title: "A", text: "one" },
      { id: "b", title: "B", text: "two", error: "couldn't read" },
      { id: "c", title: "C", text: "three", loading: true },
      { id: "d", title: "D", text: "   \n\t" },
      { id: "e", title: "E", text: "five" },
    ];
    const out = SG().usableFiles(list).map((f) => f.id).join(",");
    check("usableFiles drops error, loading and blank files, keeps order", out === "a,e", out);
    check("usableFiles tolerates junk", SG().usableFiles(null).length === 0 && SG().usableFiles([null, 3]).length === 0);
  });

  await test("planSources", () => {
    const big = [
      { id: "x", title: "X", text: "a".repeat(20000) },
      { id: "y", title: "Y", text: "b".repeat(1000) },
      { id: "z", title: "Z", text: "c".repeat(5000) },
    ];
    const plan = SG().planSources(big, {});
    const sizes = plan.map((p) => cp(p.text)).join("/");
    check("fair split 20000/1000/5000 gives 6000/1000/5000", sizes === "6000/1000/5000", sizes);
    check("fair split totals exactly 12000", plan.reduce((n, p) => n + cp(p.text), 0) === 12000);
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, title: `N${i}`, text: `file ${i} text` }));
    const p9 = SG().planSources(nine, {});
    check("more than 8 files sends only the first 8", p9.length === 8 && p9[7].file.id === "n7");
    const lead = SG().planSources([{ id: "w", title: "W", text: "  \n  hello" }], {});
    check("leading whitespace is skipped (start = its code points)", lead[0].start === 5 && lead[0].text === "hello" && lead[0].end === 10, JSON.stringify(lead[0]));
    const emoji = SG().planSources([{ id: "e", title: "E", text: "😀😀abc" }], { maxTotal: 3 });
    check("astral emoji counts as one code point", emoji[0].text === "😀😀a" && emoji[0].end - emoji[0].start === 3, JSON.stringify(emoji[0]));
    const lone = SG().planSources([{ id: "l", title: "L", text: "ab\uD800cd" }], {});
    check("lone surrogate becomes U+FFFD before slicing", lone[0].text === "ab�cd" && lone[0].end === 5, JSON.stringify(lone[0].text));
    const every = [...plan, ...p9, ...lead, ...emoji, ...lone].every((p) => p.end - p.start === cp(p.text));
    check("every planned source has end - start equal to its code points", every);
  });

  await test("wireIds", () => {
    const ids = SG().wireIds([{ id: "file 2/x" }, { id: "" }, { id: "file2x" }, { id: "ok_id.1-2" }, { id: "x".repeat(200) }, {}]);
    check("strips characters outside [A-Za-z0-9_.-]", ids[0] === "file2x", ids[0]);
    check("blank id falls back to f<index>", ids[1] === "f2", ids[1]);
    check("duplicate id falls back to f<index>", ids[2] === "f3", ids[2]);
    check("valid id kept", ids[3] === "ok_id.1-2");
    check("id capped at 128", ids[4].length === 128);
    check("ids are unique and wire-safe", new Set(ids).size === ids.length && ids.every((i) => /^[\w.-]{1,128}$/.test(i)), ids.join(","));
  });

  await test("sourceVersion", async () => {
    const text = "Cells 😀 make ATP";
    const want = nodeCrypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex").slice(0, 16);
    const got = await SG().sourceVersion(text, subtle);
    check("sourceVersion = first 16 hex of SHA-256 of the UTF-8 excerpt", got === want, `${got} vs ${want}`);
  });

  await test("school year and scope", () => {
    const y = SG().schoolYearLabel;
    check("2026-12-14 is 2026-2027", y(new Date(2026, 11, 14).getTime()) === "2026-2027");
    check("2027-03-01 is 2026-2027", y(new Date(2027, 2, 1).getTime()) === "2026-2027");
    check("2027-08-15 is 2027-2028", y(new Date(2027, 7, 15).getTime()) === "2027-2028");
    const s = SG().scopeFor({ course: "  Bio\u0007logy\nHonors  " }, new Date(2026, 11, 14).getTime());
    check("courseRef strips control chars and trims", s.courseRef === "BiologyHonors" && s.schoolYearRef === "2026-2027", JSON.stringify(s));
    check("blank course falls back to Class", SG().scopeFor({ course: " \t " }, Date.now()).courseRef === "Class");
    check("courseRef capped at 128 code points", cp(SG().scopeFor({ course: "😀".repeat(300) }, Date.now()).courseRef) === 128);
  });

  let built = null;
  await test("buildRequest", async () => {
    built = await SG().buildRequest({ assignment, files, preferences: undefined, now: () => new Date(2026, 11, 14).getTime(), newId, subtle });
    const r = built.request;
    check("top-level keys exact", keys(r) === "inputRevision,learningContext,payload,requestId,schemaVersion", keys(r));
    check("learningContext keys exact", keys(r.learningContext) === "preferences,scope,sources", keys(r.learningContext));
    check("preferences keys exact and default", keys(r.learningContext.preferences) === "detail,format,freeText,practiceFirst" && r.learningContext.preferences.format === "conciseText" && r.learningContext.preferences.practiceFirst === true);
    check("scope keys exact", keys(r.learningContext.scope) === "courseRef,schoolYearRef" && r.learningContext.scope.courseRef === "Biology Honors" && r.learningContext.scope.schoolYearRef === "2026-2027");
    check("payload keys exact", keys(r.payload) === "acceptedTargetIds,sourceIds,topic", keys(r.payload));
    check("each source has exactly the wire keys", r.learningContext.sources.every((s) => keys(s) === "end,page,sourceId,start,text,version"));
    check("payload.sourceIds equals source ids in order", JSON.stringify(r.payload.sourceIds) === JSON.stringify(r.learningContext.sources.map((s) => s.sourceId)) && r.payload.sourceIds.join(",") === "file-1,file2x", r.payload.sourceIds.join(","));
    check("acceptedTargetIds is []", Array.isArray(r.payload.acceptedTargetIds) && r.payload.acceptedTargetIds.length === 0);
    check("schemaVersion 1, inputRevision 1", r.schemaVersion === 1 && r.inputRevision === 1);
    check("requestId is wire-safe", /^[\w.-]{1,128}$/.test(r.requestId), r.requestId);
    check("topic is the assignment title", r.payload.topic === assignment.title);
    check("page is null and start skips leading whitespace", r.learningContext.sources[0].page === null && r.learningContext.sources[0].start === 3);
    check("names map sourceId to file title", built.names["file-1"] === "Chapter 3 notes.pdf" && built.names.file2x === "Worksheet");
    const long = await SG().buildRequest({ assignment: { ...assignment, title: "😀".repeat(250) }, files, now: Date.now(), newId, subtle });
    check("topic cut to 200 code points", cp(long.request.payload.topic) === 200);
    const json = JSON.stringify(r);
    const leaked = [STUDENT_NAME, TEACHER_EMAIL, PORTAL_URL, FILE_URL, RAW_ID, assignment.id, "assignmentdetail", "drive.google.com"].filter((x) => json.includes(x));
    // Proves only that assignment and file METADATA stay off the wire. File
    // text is sent on purpose; emails inside it are covered by the next test.
    check("privacy: assignment and file metadata stay off the wire (student name, teacher email, URLs, raw and assignment ids)", leaked.length === 0, leaked.join(" | "));

    const withEmail = [{ id: "mail-1", title: "Email notes", text: `  Questions? Email ${TEACHER_EMAIL} or first.last+bio@school.example.org today. Cells make ATP.` }];
    const red = await SG().buildRequest({ assignment, files: withEmail, now: Date.now(), newId, subtle });
    const src = red.request.learningContext.sources[0];
    const wire = JSON.stringify(red.request);
    check("privacy: emails inside file text are redacted on the wire", !wire.includes(TEACHER_EMAIL) && !wire.includes("first.last+bio@school.example.org") && !/@/.test(src.text), src.text);
    check("redacted text reads [email] in their place", src.text === "Questions? Email [email] or [email] today. Cells make ATP.", src.text);
    check("offsets are computed on the redacted text", src.start === 2 && src.end - src.start === cp(src.text), `${src.start}-${src.end} for ${cp(src.text)}`);
    check("version hashes the redacted text", src.version === (await SG().sourceVersion(src.text, subtle)));
    const pv = SG().previewSources(withEmail, null);
    check("the preview counts the redacted text too", pv.rows[0].sendChars === cp(src.text), `${pv.rows[0].sendChars} vs ${cp(src.text)}`);
    const t0 = Date.now();
    SG().redactEmails("a".repeat(200000) + "@");
    SG().redactEmails("a.".repeat(100000) + "@" + "b.".repeat(50000));
    check("redaction stays fast on long unbroken text", Date.now() - t0 < 500, `${Date.now() - t0} ms`);
    check("text without an @ is unchanged", (await SG().buildRequest({ assignment, files: [{ id: "x", title: "X", text: "a.b at c dot com, 5 @ 3" }], now: Date.now(), newId, subtle })).request.learningContext.sources[0].text === "a.b at c dot com, 5 @ 3");
    let code = "";
    try {
      await SG().buildRequest({ assignment, files: [{ id: "a", title: "A", text: "  " }], now: Date.now(), newId, subtle });
    } catch (e) {
      code = e.code;
    }
    check("no usable files throws code no-files", code === "no-files", code);
    const picked = await SG().buildRequest({ assignment, files, selectedIds: ["file 2/x"], now: Date.now(), newId, subtle });
    check("selectedIds limits the sources", picked.request.learningContext.sources.length === 1 && picked.request.payload.sourceIds[0] === "file2x");
  });

  await test("round 2, items 2 and 7: email redaction everywhere, code left alone", async () => {
    const IDN = "user@bücher.example";
    const PUNY = "first.last@sample.xn--p1ai";
    const ASCII = TEACHER_EMAIL;
    const withAll = { ...assignment, title: `Ask ${IDN} about cell energy`, course: `Biology (${PUNY})` };
    const fileText = `Write to ${ASCII}, ${IDN} or ${PUNY} with questions. Cells make ATP.`;
    const r = (await SG().buildRequest({ assignment: withAll, files: [{ id: "m", title: "Mail", text: fileText }], now: Date.now(), newId, subtle })).request;
    const wire = JSON.stringify(r);
    const leaked = [ASCII, IDN, PUNY, "bücher", "xn--p1ai", "first.last@"].filter((x) => wire.includes(x));
    check("no email form leaves in any field (excerpt, topic, course label)", leaked.length === 0, leaked.join(" | "));
    check("payload.topic is redacted", r.payload.topic === "Ask [email] about cell energy", r.payload.topic);
    check("scope.courseRef is redacted", r.learningContext.scope.courseRef === "Biology ([email])", r.learningContext.scope.courseRef);
    check("the excerpt redacts ASCII, internationalized and punycode addresses", r.learningContext.sources[0].text === "Write to [email], [email] or [email] with questions. Cells make ATP.", r.learningContext.sources[0].text);
    check("a long topic is cut after redaction, still within 200", cp((await SG().buildRequest({ assignment: { ...assignment, title: "x".repeat(195) + " " + IDN }, files, now: Date.now(), newId, subtle })).request.payload.topic) <= 200);

    const red = SG().redactEmails;
    // Round 3, item 2: only "(" right after a match whose last label isn't a
    // plausible real TLD keeps it. w = x@self.weight_t is now redacted (prose
    // privacy wins over code that looks like an address).
    const kept = ["result=A@np.eye(3)", "A@B.T.dot(x)", "x = A @ B", "torch.matmul(A@B, C)", "print(a@b.c)", "y = A@np.linalg.inv(B)", "z = a@b.T"];
    const mangled = kept.filter((s) => red(s) !== s);
    check("code and math with @ are left unchanged", mangled.length === 0, mangled.map((s) => `${s} -> ${red(s)}`).join(" | "));
    const emails = {
      "Email ada@x.org.": "Email [email].",
      "(ada@school.example.org)": "([email])",
      "mail: Ada.Lovelace+bio@mail.school.example.org, thanks": "mail: [email], thanks",
      [`see ${IDN}`]: "see [email]",
      [`see ${PUNY}!`]: "see [email]!",
      "über@straße.de": "[email]",
      // Round 3, item 2: these leaked through the code exemption.
      "teacher@school.edu(office hours)": "[email](office hours)",
      "**_teacher@school.edu_**": "**[email]_**",
      "ask ms.k@school.org(room 4)": "ask [email](room 4)",
      "mail rep@club.io(after 3)": "mail [email](after 3)",
      "kid@district.us(cc mom)": "[email](cc mom)",
      "first.last@sample.xn--p1ai(home)": "[email](home)",
      "w = x@self.weight_t": "w = [email]_t",
      // Round 4: k12 is a listed TLD, so it must count even though it has digits.
      "teacher@school.k12": "[email]",
      "teacher@school.k12(office)": "[email](office)",
    };
    const wrong = Object.entries(emails).filter(([s, want]) => red(s) !== want);
    check("real addresses are still redacted (with punctuation around them)", wrong.length === 0, wrong.map(([s]) => `${s} -> ${red(s)}`).join(" | "));
    const t0 = Date.now();
    red("a".repeat(200000) + "@");
    red("a.".repeat(100000) + "@" + "b.".repeat(50000));
    red("x@" + "ü".repeat(300000));
    red(("a@b." + "c".repeat(60)).repeat(5000));
    check("redaction stays fast on long unbroken text (new pattern)", Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
  });

  const sources = built ? built.request.learningContext.sources : [];
  await test("validateResult", () => {
    const good = goodResult(sources);
    check("accepts a good result (emoji source)", !rejects(() => SG().validateResult(clone(good), sources)));
    const bad = {
      "an extra key": (r) => { r.extra = 1; },
      "a missing key": (r) => { delete r.coverageGaps; },
      "a ref past the source end": (r) => { r.concepts[0].refs[0].end = sources[0].end + 1; },
      "a ref with the wrong version": (r) => { r.concepts[0].refs[0].version = "0000000000000000"; },
      "a ref to an unknown source": (r) => { r.concepts[0].recallQuestions[0].refs[0].sourceId = "nope"; },
      "4 recall questions": (r) => { const q = r.concepts[0].recallQuestions[0]; r.concepts[0].recallQuestions = [q, q, q, q]; },
      "duplicate concept ids": (r) => { r.concepts.push(clone(r.concepts[0])); },
      "non-empty targetIds": (r) => { r.concepts[0].targetIds = ["t1"]; },
      "a 201-code-point title": (r) => { r.title = "😀".repeat(201); },
      "a blank objective": (r) => { r.objectives = ["   "]; },
      "true used as an integer": (r) => { r.concepts[0].refs[0].start = true; },
    };
    for (const [name, mutate] of Object.entries(bad)) {
      const r = clone(good);
      mutate(r);
      check(`rejects ${name}`, rejects(() => SG().validateResult(r, sources), "invalid"));
    }
    check("a 200-code-point emoji title is fine", !rejects(() => SG().validateResult({ ...clone(good), title: "😀".repeat(200) }, sources)));
  });

  await test("checkReply", () => {
    const r = built.request;
    const good = goodResult(sources);
    check("rejects a requestId that does not echo", rejects(() => SG().checkReply({ requestId: "other", inputRevision: 1, result: good }, r), "mismatch"));
    check("rejects an inputRevision that does not echo", rejects(() => SG().checkReply({ requestId: r.requestId, inputRevision: 2, result: good }, r), "mismatch"));
    check("rejects a missing result", rejects(() => SG().checkReply({ requestId: r.requestId, inputRevision: 1 }, r), "invalid"));
    check("rejects a non-object reply", rejects(() => SG().checkReply(null, r)));
    const ok = SG().checkReply({ requestId: r.requestId, inputRevision: 1, result: clone(good) }, r);
    check("returns the result when valid", ok && ok.title === "Cell energy");
  });

  await test("resolveRef", () => {
    const s = sources[0];
    const got = SG().resolveRef({ sourceId: s.sourceId, version: s.version, page: null, start: s.start, end: s.start + 6 }, sources);
    check("slices by code point relative to source.start", got === "😀 Cell", JSON.stringify(got));
    check("unknown source gives null", SG().resolveRef({ sourceId: "nope", version: s.version, page: null, start: 0, end: 1 }, sources) === null);
  });

  /* --------------------------- guide store --------------------------- */

  function fakeStorage({ failSet, failRemove, withGetKeys } = {}) {
    const data = {};
    const log = [];
    const reads = { all: 0, keys: 0 };
    const st = {
      data,
      log,
      reads,
      async get(k) {
        if (typeof k === "string") return k in data ? { [k]: clone(data[k]) } : {};
        if (Array.isArray(k)) return Object.fromEntries(k.filter((x) => x in data).map((x) => [x, clone(data[x])]));
        reads.all += 1;
        return clone(data);
      },
      async set(obj) {
        log.push(["set", Object.keys(obj).sort()]);
        if (failSet && failSet(obj)) throw new Error("QUOTA_BYTES quota exceeded");
        await null;
        for (const [k, v] of Object.entries(obj)) data[k] = clone(v);
      },
      async remove(k) {
        const list = Array.isArray(k) ? k : [k];
        log.push(["remove", list.slice().sort()]);
        if (failRemove && failRemove(list)) throw new Error("remove failed");
        for (const x of list) delete data[x];
      },
    };
    if (withGetKeys) {
      st.getKeys = async () => {
        reads.keys += 1;
        return Object.keys(data);
      };
    }
    return st;
  }
  function fakeLocks() {
    const names = [];
    let chain = Promise.resolve();
    return {
      names,
      request(name, fn) {
        names.push(name);
        const run = chain.then(() => fn({ name }));
        chain = run.catch(() => {});
        return run;
      },
    };
  }
  function guideFor(assignmentId, createdAt, extra = {}) {
    const result = goodResult(sources);
    return SG().makeGuide({
      request: built.request,
      names: built.names,
      result,
      assignment: { id: assignmentId, title: `Title ${assignmentId}`, course: "Biology Honors" },
      guideId: `guide-${assignmentId}-${createdAt}`,
      now: createdAt,
      ...extra,
    });
  }

  await test("makeGuide", () => {
    const g = guideFor("A", 1000);
    check("guide record keys", keys(g) === "assignmentId,assignmentTitle,course,createdAt,guideId,preferences,requestId,result,revision,schemaVersion,scope,sourceNames,sources,topic", keys(g));
    check("guide copies identity from the request", g.requestId === built.request.requestId && g.revision === 1 && g.schemaVersion === 1 && g.topic === built.request.payload.topic);
    check("guide keeps the exact wire sources", JSON.stringify(g.sources) === JSON.stringify(built.request.learningContext.sources));
    check("guide keeps scope and preferences", JSON.stringify(g.scope) === JSON.stringify(built.request.learningContext.scope) && JSON.stringify(g.preferences) === JSON.stringify(built.request.learningContext.preferences));
    check("guide keeps display names separately", g.sourceNames["file-1"] === "Chapter 3 notes.pdf");
  });

  await test("createStore save/list/get", async () => {
    const storage = fakeStorage();
    const locks = fakeLocks();
    const store = SG().createStore({ storage, locks, now: () => 5 });
    const g = guideFor("A", 1000);
    const out = await store.save(g);
    const want = Buffer.byteLength(JSON.stringify(g), "utf8");
    check("save writes guide and index in ONE set call", storage.log.length === 1 && storage.log[0][1].join(",") === `fa-guide:${g.guideId},fa-guides-index`, JSON.stringify(storage.log));
    check("save runs inside the fa-guides lock", locks.names.length === 1 && locks.names[0] === "fa-guides");
    const entry = storage.data["fa-guides-index"][g.guideId];
    check("index entry has exactly the listed keys", keys(entry) === "assignmentId,assignmentTitle,bytes,course,createdAt,title", keys(entry));
    check("index entry values", entry.assignmentId === "A" && entry.assignmentTitle === "Title A" && entry.title === "Cell energy" && entry.createdAt === 1000);
    check("bytes is the UTF-8 length of the stored JSON", entry.bytes === want && out.bytes === want, `${entry.bytes} vs ${want}`);
    await store.save(guideFor("B", 3000));
    await store.save(guideFor("C", 2000));
    const list = await store.list();
    check("list is newest first with guideId", list.map((e) => e.assignmentId).join("") === "BCA" && list[0].guideId === "guide-B-3000", list.map((e) => e.guideId).join(","));
    const got = await store.get(g.guideId);
    check("get returns the stored record", got && got.guideId === g.guideId && got.result.title === "Cell energy");
    check("get of a missing guide is null", (await store.get("guide-nope")) === null);
    const damaged = async (record) => {
      storage.data["fa-guide:broken"] = record;
      try {
        await store.get("broken");
        return "resolved";
      } catch (e) {
        return e.code;
      }
    };
    check("get of a malformed record rejects with damaged", (await damaged({ guideId: "broken" })) === "damaged");
    // The exact record from the review that crashed the reader.
    check("get of {guideId, result: {}, sources: []} rejects with damaged", (await damaged({ guideId: "broken", result: {}, sources: [] })) === "damaged");
    const badSource = clone(g);
    badSource.guideId = "broken";
    badSource.sources[0].end += 5; // offsets no longer match the text
    check("get of a record with a broken source rejects with damaged", (await damaged(badSource)) === "damaged");
    const badRef = clone(g);
    badRef.guideId = "broken";
    badRef.result.concepts[0].refs[0].end = badRef.sources[0].end + 1; // ref outside its source
    check("get of a record with a ref outside its sources rejects with damaged", (await damaged(badRef)) === "damaged");
    const badNames = clone(g);
    badNames.guideId = "broken";
    badNames.sourceNames = "oops";
    check("get of a record with bad sourceNames rejects with damaged", (await damaged(badNames)) === "damaged");
  });

  await test("concurrent saves both land", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    await Promise.all([store.save(guideFor("A", 1)), store.save(guideFor("B", 2))]);
    const idx = storage.data["fa-guides-index"];
    check("two concurrent saves through a FIFO lock both land in the index", idx && Object.keys(idx).length === 2);
  });

  await test("store without locks fails closed", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: undefined, now: () => 5 });
    let threw = false;
    try {
      await store.save(guideFor("A", 1));
    } catch {
      threw = true;
    }
    check("save without navigator.locks throws and writes nothing", threw && storage.log.length === 0);
  });

  await test("errorMessage basics", () => {
    const m = SG().errorMessage;
    const abort = new Error("This operation was aborted");
    abort.name = "AbortError";
    check("abort: took too long", m(abort) === "The coach took too long. Try again.");
    check("auth: coach code", m(new Error("authentication required")) === "Your coach code didn't work. Check it in the sidebar (⚙ → coach server).");
    check("TypeError: couldn't reach", m(new TypeError("Failed to fetch")) === "Couldn't reach the coach. Check your internet and try again.");
    const inv = new Error("bad");
    inv.code = "invalid";
    const mis = new Error("bad");
    mis.code = "mismatch";
    check("invalid/mismatch: couldn't use", m(inv) === "The coach sent back a guide we couldn't use. Try again." && m(mis) === m(inv));
    const server = "Selected material is too large. Narrow the sources and try again.";
    check("short server sentence shown as-is", m(new Error(server)) === server);
    check("anything else: generic", m(new Error("x".repeat(300))) === "Something went wrong. Try again." && m(null) === "Something went wrong. Try again.");
    check("quota: storage is full", m(new Error("QUOTA_BYTES quota exceeded")) === "Storage is full. Delete an old guide and try again.");
  });

  /* ------------------------ retention and budget ------------------------ */

  const padded = (assignmentId, createdAt, bytes) => {
    const g = guideFor(assignmentId, createdAt);
    const base = Buffer.byteLength(JSON.stringify(g), "utf8");
    g.sourceNames.pad = "x".repeat(Math.max(0, bytes - base - 9)); // ,"pad":"" adds 9 bytes
    return g;
  };
  const indexOf = (storage) => storage.data["fa-guides-index"] || {};
  /** What every fa-guide:* record on disk takes, indexed or not (the budget is about real bytes). */
  const storedBytes = (storage) =>
    Object.keys(storage.data)
      .filter((k) => k.startsWith("fa-guide:"))
      .reduce((n, k) => n + Buffer.byteLength(JSON.stringify(storage.data[k]), "utf8"), 0);

  await test("retention: 3 per assignment", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const b = guideFor("B", 50);
    await store.save(b);
    for (const t of [10, 20, 30]) await store.save(guideFor("A", t));
    const out = await store.save(guideFor("A", 40));
    const idx = indexOf(storage);
    const aIds = Object.keys(idx).filter((id) => idx[id].assignmentId === "A").sort();
    check("4th guide for an assignment evicts its oldest", aIds.join(",") === "guide-A-20,guide-A-30,guide-A-40", aIds.join(","));
    check("evicted guide key removed", !("fa-guide:guide-A-10" in storage.data) && out.evicted.join(",") === "guide-A-10");
    check("other assignments survive", idx[b.guideId] && `fa-guide:${b.guideId}` in storage.data);
    // Round 3, item 7: invariants, not call order. Exactly the intended
    // guides are indexed and readable, and nothing else is left on disk.
    check("exactly the intended guides are indexed", Object.keys(idx).sort().join(",") === "guide-A-20,guide-A-30,guide-A-40,guide-B-50", Object.keys(idx).sort().join(","));
    check("every guide key on disk is an indexed guide", Object.keys(storage.data).filter((k) => k.startsWith("fa-guide:")).every((k) => idx[k.slice(9)]));
  });

  await test("retention: 2,000,000-byte budget", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const g1 = padded("A", 1, 800000);
    const g2 = padded("B", 2, 800000);
    const g3 = padded("C", 3, 800000);
    await store.save(g1);
    await store.save(g2);
    const out = await store.save(g3);
    const idx = indexOf(storage);
    const total = Object.values(idx).reduce((n, e) => n + e.bytes, 0);
    check("third big guide evicts the oldest", !idx[g1.guideId] && idx[g2.guideId] && idx[g3.guideId] && out.evicted.join(",") === g1.guideId, Object.keys(idx).join(","));
    check("the guide being saved is kept", `fa-guide:${g3.guideId}` in storage.data);
    check("total index bytes stay within the budget", total <= 2000000, String(total));
  });

  await test("retention: too big and failed writes", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    let code = "";
    try {
      await store.save(padded("A", 1, 2000001));
    } catch (e) {
      code = e.code;
    }
    check("a single guide over 2,000,000 bytes throws too-big", code === "too-big", code);
    check("too-big writes nothing", storage.log.length === 0);

    // Round 3, item 7: the failure hits only the set() carrying the new
    // guide, not every set.
    const flag = { fail: false };
    const s2 = fakeStorage({ failSet: (obj) => flag.fail && "fa-guide:guide-A-40" in obj });
    const st2 = SG().createStore({ storage: s2, locks: fakeLocks(), now: () => 5 });
    for (const t of [10, 20, 30]) await st2.save(guideFor("A", t));
    const before = JSON.stringify(s2.data);
    flag.fail = true;
    let threw = false;
    try {
      await st2.save(guideFor("A", 40));
    } catch {
      threw = true;
    }
    check("a failing replacement set rejects the save", threw);
    check("a failing replacement set keeps the previous index and records", JSON.stringify(s2.data) === before);
  });

  await test("remove", async () => {
    const storage = fakeStorage();
    const locks = fakeLocks();
    const store = SG().createStore({ storage, locks, now: () => 5 });
    const g = guideFor("A", 1);
    await store.save(g);
    await store.remove(g.guideId);
    check("remove deletes the index entry and the key", !indexOf(storage)[g.guideId] && !(`fa-guide:${g.guideId}` in storage.data));
    check("remove runs inside the fa-guides lock", locks.names.length === 2 && locks.names.every((n) => n === "fa-guides"));
  });

  await test("shortText", () => {
    const st = SG().shortText;
    const short = st("Short and sweet.");
    check("short text is whole with more false", short.short === "Short and sweet." && short.more === false);
    const s1 = "Cells store energy in ATP. ".repeat(5); // 135
    const text = s1 + "Then a very long sentence keeps going and going without stopping for a period anywhere near the limit at all so it runs on";
    const out = st(text);
    check("cuts at a sentence end at or before 220", out.more === true && out.short.endsWith("ATP.") && cp(out.short) <= 220, JSON.stringify(out.short));
    const noStop = "word ".repeat(80);
    const o2 = st(noStop);
    check("no sentence end cuts at a space with …", o2.more === true && o2.short.endsWith("…") && cp(o2.short) <= 221, JSON.stringify(o2.short.slice(-12)));
    const emoji = "😀".repeat(300);
    const o3 = st(emoji);
    check("never splits an emoji", o3.more === true && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(o3.short) && !/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(o3.short));
  });

  await test("previewSources selection", () => {
    const list = [
      { id: "a", title: "A", text: "a".repeat(100) },
      { id: "b", title: "B", text: "b".repeat(200) },
      { id: "c", title: "C", text: "c".repeat(300) },
    ];
    const all = SG().previewSources(list);
    const some = SG().previewSources(list, ["a", "c"]);
    check("default selects every file", all.selectedCount === 3 && all.totalSend === 600);
    check("unticks lower totalSend and selectedCount", some.selectedCount === 2 && some.totalSend === 400 && some.rows[1].selected === false && some.rows[1].sendChars === 0);
    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, title: `N${i}`, text: "x".repeat(10) }));
    const p9 = SG().previewSources(nine);
    check("only the first 8 start ticked", p9.selectedCount === 8 && p9.rows[8].selected === false);
  });

  /* ---------------------- ClaudeCoach.studyGuide ---------------------- */

  const realSetTimeout = globalThis.setTimeout;
  /* -------------- review fix round, 5: orphan sweep -------------- */

  const saveCode = async (store, g) => {
    try {
      await store.save(g);
      return "saved";
    } catch (e) {
      return e.code || e.message;
    }
  };

  const guideKeysIn = (storage) => Object.keys(storage.data).filter((k) => k.startsWith("fa-guide:")).sort();

  await test("review 5 + round 3: a failed eviction remove leaves only a null placeholder", async () => {
    const flag = { fail: false };
    const storage = fakeStorage({ failRemove: () => flag.fail });
    const locks = fakeLocks();
    const store = SG().createStore({ storage, locks, now: () => 5 });
    for (const t of [10, 20, 30]) await store.save(guideFor("A", t));
    flag.fail = true;
    const code = await saveCode(store, guideFor("A", 40));
    check("the save still succeeds (the eviction was in the same write)", code === "saved", code);
    check("exactly the intended guides are indexed and readable", Object.keys(indexOf(storage)).sort().join(",") === "guide-A-20,guide-A-30,guide-A-40", Object.keys(indexOf(storage)).sort().join(","));
    check("the evicted guide is only a null placeholder", storage.data["fa-guide:guide-A-10"] === null && (await store.get("guide-A-10")) === null);
    flag.fail = false;
    await store.sweep();
    check("once removes work again, the sweep removes the placeholder", guideKeysIn(storage).join(",") === "fa-guide:guide-A-20,fa-guide:guide-A-30,fa-guide:guide-A-40", guideKeysIn(storage).join(","));
    // An orphan left by an older version is still swept by the next sweep.
    storage.data["fa-guide:orphan-1"] = guideFor("Z", 1);
    const before = locks.names.length;
    const out = await store.sweep();
    check("sweep removes the orphan", !("fa-guide:orphan-1" in storage.data) && out.removed.join(",") === "fa-guide:orphan-1", JSON.stringify(out));
    check("sweep keeps every indexed guide", guideKeysIn(storage).join(",") === "fa-guide:guide-A-20,fa-guide:guide-A-30,fa-guide:guide-A-40");
    check("sweep runs inside the fa-guides lock", locks.names.length === before + 1 && locks.names[before] === "fa-guides");
  });

  await test("review 5: every save sweeps", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    storage.data["fa-guide:orphan-1"] = guideFor("Z", 1);
    await store.save(guideFor("A", 10));
    check("a save removes an unindexed guide key", !("fa-guide:orphan-1" in storage.data) && "fa-guide:guide-A-10" in storage.data);
  });

  await test("review 5: delete with a failed remove is swept later", async () => {
    const flag = { fail: false };
    const storage = fakeStorage({ failRemove: () => flag.fail });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const g = guideFor("A", 1);
    await store.save(g);
    flag.fail = true;
    let threw = false;
    try {
      await store.remove(g.guideId);
    } catch {
      threw = true;
    }
    check("delete still drops the index entry when the key remove fails", !threw && !indexOf(storage)[g.guideId]);
    check("the record is left only as a null placeholder", storage.data[`fa-guide:${g.guideId}`] === null);
    flag.fail = false;
    await store.remove("guide-nothing");
    check("the next delete sweeps the orphan", !(`fa-guide:${g.guideId}` in storage.data));
  });

  await test("review 5: orphans count toward the byte budget", async () => {
    // Only the orphan can't be removed; evicting real guides still works.
    const storage = fakeStorage({ failRemove: (list) => list.includes("fa-guide:orphan-big") });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    storage.data["fa-guide:orphan-big"] = padded("Z", 0, 800000);
    const g1 = padded("A", 1, 800000);
    const g2 = padded("B", 2, 800000);
    await store.save(g1);
    const out = await store.save(g2);
    check("an unremovable 800 KB orphan makes room by evicting the oldest guide", out.evicted.join(",") === g1.guideId && !indexOf(storage)[g1.guideId] && indexOf(storage)[g2.guideId], JSON.stringify(out));
    check("stored guide bytes stay within the budget", storedBytes(storage) <= 2000000, String(storedBytes(storage)));
  });

  /* ------------- round 2, items 3 + 4: budget and damaged index ------------- */

  await test("round 2, item 3: remove() always rejecting never beats the budget", async () => {
    const storage = fakeStorage({ failRemove: () => true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    storage.data["fa-guide:orphan-big"] = padded("Z", 0, 800000);
    const codes = [];
    const sizes = [];
    for (let i = 1; i <= 5; i++) {
      codes.push(await saveCode(store, padded(String.fromCharCode(64 + i), i, 800000)));
      sizes.push(storedBytes(storage));
    }
    // Round 3, item 7: evictions are nulls in the same write, so these saves
    // succeed; what must hold is the budget, the newest guide, and that
    // every leftover is the orphan or a null placeholder.
    check("each save that fits after evicting succeeds", codes.every((c) => c === "saved"), codes.join(","));
    check("stored guide bytes stay within 2,000,000 after every save", sizes.every((n) => n <= 2000000), sizes.join(","));
    check("the newest guide is indexed and readable", Object.keys(indexOf(storage)).join(",") === "guide-E-5" && !!(await store.get("guide-E-5")), Object.keys(indexOf(storage)).join(","));
    check("every unindexed key is the orphan or a null placeholder", guideKeysIn(storage).every((k) => indexOf(storage)[k.slice(9)] || k === "fa-guide:orphan-big" || storage.data[k] === null), guideKeysIn(storage).join(","));
    check("the refused saves say so in plain words", SG().errorMessage({ code: "no-room", message: "x" }) === "Couldn't make room to save it. Try again later.");

    // An orphan so big that the new guide can't fit even with every other
    // guide gone: refuse up front and never touch the indexed guides.
    const s2 = fakeStorage({ failRemove: () => true });
    const st2 = SG().createStore({ storage: s2, locks: fakeLocks(), now: () => 5 });
    await st2.save(padded("A", 1, 300000));
    s2.data["fa-guide:orphan-huge"] = padded("Z", 0, 1500000);
    const before = JSON.stringify(s2.data);
    const code = await saveCode(st2, padded("B", 2, 800000));
    check("an unremovable orphan that leaves no room refuses the save", code === "no-room", code);
    check("the indexed guide is kept and readable", Object.keys(indexOf(s2)).join(",") === "guide-A-1" && !!(await st2.get("guide-A-1")));
    check("storage is exactly as before the refused save", JSON.stringify(s2.data) === before);
  });

  await test("round 2, item 3: key enumeration failing fails closed", async () => {
    const storage = fakeStorage({ withGetKeys: true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    await store.save(guideFor("A", 1));
    storage.getKeys = async () => {
      throw new Error("keys unavailable");
    };
    storage.data["fa-guide:orphan-1"] = guideFor("Z", 1);
    const logLen = storage.log.length;
    const code = await saveCode(store, guideFor("B", 2));
    check("save rejects with keys-failed", code === "keys-failed", code);
    check("nothing is written or removed", storage.log.length === logLen, JSON.stringify(storage.log.slice(logLen)));
    check("the message says to try again", SG().errorMessage({ code: "keys-failed", message: "x" }) === "Couldn't check your saved guides. Try again.");
    let swept = "";
    try {
      await store.sweep();
    } catch (e) {
      swept = e.code;
    }
    check("a sweep that can't list keys removes nothing", swept === "keys-failed" && "fa-guide:orphan-1" in storage.data);
  });

  await test("round 2, item 4: a damaged index is rebuilt, never swept", async () => {
    const good = guideFor("A", 1);
    const seedDamaged = (indexValue) => {
      const storage = fakeStorage();
      storage.data["fa-guides-index"] = indexValue;
      storage.data[`fa-guide:${good.guideId}`] = clone(good);
      storage.data["fa-guide:bad"] = { guideId: "bad", result: {}, sources: [] };
      return storage;
    };

    const s1 = seedDamaged([{ assignmentId: "A" }]);
    const st1 = SG().createStore({ storage: s1, locks: fakeLocks(), now: () => 5 });
    check("list() of an array index shows nothing (no '0' rows)", (await st1.list()).length === 0);
    await st1.sweep();
    check("an array index with one valid record keeps the record", `fa-guide:${good.guideId}` in s1.data);
    const idx1 = indexOf(s1);
    check("the rebuilt index lists it", !Array.isArray(idx1) && Object.keys(idx1).join(",") === good.guideId && idx1[good.guideId].assignmentId === "A" && idx1[good.guideId].title === "Cell energy" && idx1[good.guideId].createdAt === 1, JSON.stringify(idx1));
    check("the rebuilt entry counts the record's real bytes", idx1[good.guideId] && idx1[good.guideId].bytes === Buffer.byteLength(JSON.stringify(good), "utf8"));
    check("an invalid record is left alone during the rebuild", "fa-guide:bad" in s1.data);
    check("list() shows the rebuilt guide", (await st1.list()).map((e) => e.guideId).join(",") === good.guideId);
    await st1.sweep();
    check("after the rebuild, normal sweeps run (the unindexed invalid record goes)", !("fa-guide:bad" in s1.data) && `fa-guide:${good.guideId}` in s1.data);

    const s2 = seedDamaged({ [good.guideId]: { assignmentId: 5, bytes: "x" } });
    const st2 = SG().createStore({ storage: s2, locks: fakeLocks(), now: () => 5 });
    const g2 = guideFor("B", 2);
    await st2.save(g2);
    check("an index with wrong field types never deletes a valid record on save", `fa-guide:${good.guideId}` in s2.data && `fa-guide:${g2.guideId}` in s2.data);
    check("save rebuilds, then adds the new guide", Object.keys(indexOf(s2)).sort().join(",") === [good.guideId, g2.guideId].sort().join(","), JSON.stringify(indexOf(s2)));

    const s3 = seedDamaged("not an index");
    const st3 = SG().createStore({ storage: s3, locks: fakeLocks(), now: () => 5 });
    await st3.remove("guide-nothing");
    check("Delete with a damaged index rebuilds and keeps the valid record", `fa-guide:${good.guideId}` in s3.data && !!indexOf(s3)[good.guideId]);
  });

  await test("review 5: sweep is bounded and prefers getKeys", async () => {
    const storage = fakeStorage({ withGetKeys: true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    for (let i = 0; i < 60; i++) storage.data[`fa-guide:orphan-${i}`] = { guideId: `orphan-${i}` };
    storage.data.settings = { keep: true };
    const first = await store.sweep();
    check("one sweep removes at most 50 orphans", first.removed.length === 50 && guideKeysIn(storage).length === 10, String(first.removed.length));
    const second = await store.sweep();
    check("the next sweep removes the rest", second.removed.length === 10 && guideKeysIn(storage).length === 0);
    check("sweep never touches other keys", storage.data.settings && storage.data.settings.keep === true);
    check("sweep uses getKeys when it exists", storage.reads.keys >= 2 && storage.reads.all === 0, JSON.stringify(storage.reads));
    const plain = fakeStorage();
    const st2 = SG().createStore({ storage: plain, locks: fakeLocks(), now: () => 5 });
    plain.data["fa-guide:orphan-x"] = { guideId: "orphan-x" };
    await st2.sweep();
    check("without getKeys it falls back to get(null)", plain.reads.all >= 1 && !("fa-guide:orphan-x" in plain.data));
  });

  /* -------- round 3: one replacement write, tombstones, recovery -------- */

  const ids = (storage) => Object.keys(indexOf(storage)).sort().join(",");
  /** Every fa-guide:* key holding a null placeholder (a tombstone). */
  const nullKeys = (storage) => guideKeysIn(storage).filter((k) => storage.data[k] === null);
  /** Indexed guides whose record is really there and readable. */
  const liveIds = async (store, storage) => {
    const out = [];
    for (const id of Object.keys(indexOf(storage)).sort()) if (await store.get(id).catch(() => null)) out.push(id);
    return out.join(",");
  };
  /** A failure only on the set() that carries the new guide's record. */
  const failOn = (guideId, flag) => (obj) => flag.fail && Object.prototype.hasOwnProperty.call(obj, `fa-guide:${guideId}`);

  await test("round 3, item 1: a failed replacement write loses nothing", async () => {
    // Per-assignment eviction: the 4th guide for A replaces the oldest.
    const flag = { fail: false };
    const storage = fakeStorage({ failSet: failOn("guide-A-40", flag) });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    for (const t of [10, 20, 30]) await store.save(guideFor("A", t));
    const before = JSON.stringify(storage.data);
    flag.fail = true;
    const code = await saveCode(store, guideFor("A", 40));
    check("the save rejects", code !== "saved", code);
    check("all 3 saved guides are still indexed", ids(storage) === "guide-A-10,guide-A-20,guide-A-30", ids(storage));
    check("all 3 records are still there and readable", (await liveIds(store, storage)) === "guide-A-10,guide-A-20,guide-A-30", await liveIds(store, storage));
    check("storage is exactly as before", JSON.stringify(storage.data) === before);
    flag.fail = false;
    const out = await store.save(guideFor("A", 40));
    check("a successful replacement keeps exactly the intended guides", ids(storage) === "guide-A-20,guide-A-30,guide-A-40" && (await liveIds(store, storage)) === ids(storage), ids(storage));
    check("the evicted record is gone (or only a null placeholder)", storage.data["fa-guide:guide-A-10"] == null && out.evicted.join(",") === "guide-A-10");

    // Budget eviction: three 600 KB guides, a 4th one needs the oldest gone.
    const f2 = { fail: false };
    const s2 = fakeStorage({ failSet: failOn("guide-D-4", f2) });
    const st2 = SG().createStore({ storage: s2, locks: fakeLocks(), now: () => 5 });
    for (const [a, t] of [["A", 1], ["B", 2], ["C", 3]]) await st2.save(padded(a, t, 600000));
    f2.fail = true;
    await saveCode(st2, padded("D", 4, 600000));
    check("budget eviction: a failed write keeps all 3 guides", ids(s2) === "guide-A-1,guide-B-2,guide-C-3" && (await liveIds(st2, s2)) === ids(s2), ids(s2));
    f2.fail = false;
    await st2.save(padded("D", 4, 600000));
    check("budget eviction: success keeps B, C, D", ids(s2) === "guide-B-2,guide-C-3,guide-D-4" && (await liveIds(st2, s2)) === ids(s2), ids(s2));
    check("budget eviction: stored bytes stay within the budget", storedBytes(s2) <= 2000000, String(storedBytes(s2)));
  });

  await test("round 3, item 1: evictions land in the same write, removes are only cleanup", async () => {
    const storage = fakeStorage({ failRemove: () => true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    for (const t of [10, 20, 30, 40]) await store.save(guideFor("A", t));
    check("with remove() always failing, the save still succeeds", ids(storage) === "guide-A-20,guide-A-30,guide-A-40" && (await liveIds(store, storage)) === ids(storage), ids(storage));
    check("the evicted guide is left as a null placeholder, never a readable record", storage.data["fa-guide:guide-A-10"] === null && nullKeys(storage).join(",") === "fa-guide:guide-A-10", nullKeys(storage).join(","));
  });

  await test("round 3, item 7: failed cleanup leaves only bounded null placeholders", async () => {
    const storage = fakeStorage({ failRemove: () => true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const codes = [];
    for (let t = 1; t <= 70; t++) codes.push(await saveCode(store, guideFor("A", t)));
    const nulls = nullKeys(storage).length;
    check("placeholders never pass LIMITS.maxPlaceholders", nulls <= SG().LIMITS.maxPlaceholders, `${nulls} > ${SG().LIMITS.maxPlaceholders}`);
    check("every non-indexed guide key is a null placeholder", guideKeysIn(storage).every((k) => indexOf(storage)[k.slice(9)] || storage.data[k] === null));
    check("once the cap is hit the save is refused with no-room", codes.includes("no-room") && codes.slice(0, 50).every((c) => c === "saved"), codes.join(","));
    check("a refused save still keeps the 3 newest saved guides", Object.keys(indexOf(storage)).length === 3 && (await liveIds(store, storage)) === ids(storage), ids(storage));
    check("stored bytes stay within the budget", storedBytes(storage) <= 2000000);
  });

  /* ---- round 4: the leftover cap limits broken cleanup, not eviction size ---- */

  await test("round 4: the cap keeps the 3 newest and recovers once cleanup works", async () => {
    const flag = { fail: true };
    const storage = fakeStorage({ failRemove: () => flag.fail });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const codes = [];
    for (let t = 1; t <= 60; t++) codes.push(await saveCode(store, guideFor("A", t)));
    const firstRefused = codes.indexOf("no-room") + 1;
    check("saves are refused once 50 leftovers can't be removed", firstRefused === 54, codes.join(","));
    check("the refused save keeps exactly the 3 newest saved guides", ids(storage) === "guide-A-51,guide-A-52,guide-A-53", ids(storage));
    flag.fail = false;
    check("once cleanup works again the next save goes through", (await saveCode(store, guideFor("A", 61))) === "saved");
    check("and the leftovers are gone", nullKeys(storage).length === 0, String(nullKeys(storage).length));
    check("the 3 newest are kept after recovery", ids(storage) === "guide-A-52,guide-A-53,guide-A-61", ids(storage));
  });

  await test("round 4: Delete can't pile up leftovers past the cap", async () => {
    const storage = fakeStorage({ failRemove: () => true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const codes = [];
    for (let t = 1; t <= 66; t++) {
      const g = guideFor("B", t);
      const c = await saveCode(store, g);
      codes.push(c);
      if (c === "saved") await store.remove(g.guideId);
    }
    const nulls = nullKeys(storage).length;
    check("save/delete cycles stop adding leftovers at the cap", nulls <= SG().LIMITS.maxPlaceholders, `${nulls} leftovers`);
    check("saves are refused once the cap is hit", codes.includes("no-room"), codes.join(","));
    check("stored bytes stay within the budget", storedBytes(storage) <= 2000000);
  });

  await test("round 4: a large eviction batch on healthy storage is allowed", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    // 60 guides for 60 assignments, then one guide big enough to need many evictions.
    for (let t = 1; t <= 60; t++) await store.save(guideFor("C" + t, t));
    const before = Object.keys(indexOf(storage)).length;
    const big = guideFor("BIG", 1000);
    // Sized so it fits only once every other guide is down to a 4-byte tombstone.
    const target = SG().LIMITS.budgetBytes - before * 4 - 200;
    big.padding = "";
    big.padding = "x".repeat(target - Buffer.byteLength(JSON.stringify(big)));
    const room = SG().LIMITS.budgetBytes - storedBytes(storage);
    check("setup: the big guide can't fit without evicting many", Buffer.byteLength(JSON.stringify(big)) > room && before > 51, `${before} guides, room ${room}`);
    const code = await saveCode(store, big);
    const evicted = before - (Object.keys(indexOf(storage)).length - 1);
    check("the save goes through", code === "saved", code);
    check("it evicted more than the leftover cap", evicted > SG().LIMITS.maxPlaceholders, `${evicted} evicted`);
    check("no leftovers remain on healthy storage", nullKeys(storage).length === 0);
  });

  await test("round 3, item 3: a deleted guide stays deleted through recovery", async () => {
    const storage = fakeStorage({ failRemove: () => true });
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const g = guideFor("A", 1);
    const keep = guideFor("B", 2);
    await store.save(g);
    await store.save(keep);
    await store.remove(g.guideId);
    check("Delete unindexes the guide", !indexOf(storage)[g.guideId]);
    check("Delete leaves no readable record, even with remove() failing", storage.data[`fa-guide:${g.guideId}`] == null, JSON.stringify(storage.data[`fa-guide:${g.guideId}`])?.slice(0, 40));
    storage.data["fa-guides-index"] = [{ broken: true }]; // damage the index
    await store.sweep();
    check("the rebuild never brings the deleted guide back", !(await store.list()).some((e) => e.guideId === g.guideId) && (await store.get(g.guideId)) === null, ids(storage));
    check("the other guide is rebuilt", (await store.list()).map((e) => e.guideId).join(",") === keep.guideId);
    await store.sweep();
    check("later sweeps don't bring it back either", !indexOf(storage)[g.guideId]);
    // The same with the index removed instead of damaged.
    delete storage.data["fa-guides-index"];
    await store.sweep();
    check("a missing index doesn't bring it back either", !indexOf(storage)[g.guideId] && !!indexOf(storage)[keep.guideId], ids(storage));
  });

  await test("round 3, item 4: a missing index rebuilds instead of deleting", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    for (const [a, t] of [["A", 1], ["B", 2], ["C", 3]]) await store.save(guideFor(a, t));
    delete storage.data["fa-guides-index"];
    await store.sweep();
    check("all 3 guides are still listed", (await store.list()).map((e) => e.guideId).sort().join(",") === "guide-A-1,guide-B-2,guide-C-3", (await store.list()).map((e) => e.guideId).join(","));
    check("all 3 records are still on disk", guideKeysIn(storage).length === 3 && (await liveIds(store, storage)) === "guide-A-1,guide-B-2,guide-C-3");
    // Same, when the first thing to run is a save.
    delete storage.data["fa-guides-index"];
    await store.save(guideFor("D", 4));
    check("a save with no index keeps the old guides too", ids(storage) === "guide-A-1,guide-B-2,guide-C-3,guide-D-4", ids(storage));

    const empty = fakeStorage();
    const st2 = SG().createStore({ storage: empty, locks: fakeLocks(), now: () => 5 });
    await st2.sweep();
    check("a genuinely empty install stays empty", (await st2.list()).length === 0 && guideKeysIn(empty).length === 0);

    const onlyNulls = fakeStorage();
    onlyNulls.data["fa-guide:gone-1"] = null;
    const st3 = SG().createStore({ storage: onlyNulls, locks: fakeLocks(), now: () => 5 });
    await st3.sweep();
    check("only null placeholders and no index: nothing is rebuilt, placeholders swept", (await st3.list()).length === 0 && guideKeysIn(onlyNulls).length === 0);
  });

  await test("round 3, item 5: getListed needs the index entry and a record", async () => {
    const storage = fakeStorage();
    const store = SG().createStore({ storage, locks: fakeLocks(), now: () => 5 });
    const g = guideFor("A", 1);
    await store.save(g);
    check("an indexed guide with its record is returned", (await store.getListed(g.guideId))?.guideId === g.guideId);
    const entry = clone(indexOf(storage)[g.guideId]);
    delete indexOf(storage)[g.guideId];
    check("an unindexed record is not returned", (await store.getListed(g.guideId)) === null);
    storage.data["fa-guides-index"] = { [g.guideId]: entry };
    storage.data[`fa-guide:${g.guideId}`] = null;
    check("an indexed null placeholder is not returned", (await store.getListed(g.guideId)) === null);
  });

  const delays = [];
  globalThis.setTimeout = (fn, ms, ...rest) => {
    delays.push(ms);
    return realSetTimeout(fn, ms, ...rest);
  };
  const envelope = (req, result, over = {}) => ({ ok: true, result: { requestId: req.requestId, inputRevision: req.inputRevision, result, ...over } });
  const reply = (body) => async () => ({ json: async () => body });

  // The config whose /health passed. Deliberately not what settings say.
  const PIN = { url: "https://pinned.example.test", token: "pinned-code" };

  await test("ClaudeCoach.studyGuide", async () => {
    const coach = new globalThis.FA.ClaudeCoach();
    const req = built.request;
    posted.length = 0;
    delays.length = 0;
    settingsReads = 0;
    fetchImpl = reply(envelope(req, goodResult(sources)));
    const result = await coach.studyGuide(req, { bridge: PIN });
    check("posts method studyGuide with the request verbatim", posted.length === 1 && posted[0].body.method === "studyGuide" && JSON.stringify(posted[0].body.payload) === JSON.stringify(req));
    check("posts to the pinned bridge, not the one in settings", posted[0] && posted[0].url === "https://pinned.example.test/coach", posted[0] && posted[0].url);
    check("sends the pinned code", posted[0] && posted[0].headers["X-FA-Token"] === "pinned-code", posted[0] && JSON.stringify(posted[0].headers));
    check("does not reload settings", settingsReads === 0, String(settingsReads));
    check("waits up to 90 s", delays.includes(90000), delays.join(","));
    check("returns the validated result", result && result.title === "Cell energy");

    posted.length = 0;
    let noPin = null;
    try {
      await coach.studyGuide(req);
    } catch (e) {
      noPin = e;
    }
    check("without a pinned bridge it refuses with no-coach and posts nothing", noPin && noPin.code === "no-coach" && posted.length === 0, noPin ? noPin.message : "resolved");

    posted.length = 0;
    settingsReads = 0;
    fetchImpl = reply({ ok: true, result: { summary: "Short." } });
    await coach.summarize("Some text", { title: "T" });
    check("other methods still read settings and use that server", posted.length === 1 && posted[0].url === "https://coach.example.test/coach" && settingsReads === 1, posted[0] && posted[0].url);

    const outcomes = [];
    const cases = {
      "an {error} body rejects with that sentence": [reply({ error: "Selected material is too large. Narrow the sources and try again." }), (e) => e.message === "Selected material is too large. Narrow the sources and try again."],
      "an echo mismatch rejects": [reply(envelope(req, goodResult(sources), { requestId: "someone-else" })), (e) => e.code === "mismatch"],
      "an invalid result rejects": [reply(envelope(req, { ...goodResult(sources), extra: true })), (e) => e.code === "invalid"],
      "a fetch rejection rejects": [async () => { throw new TypeError("Failed to fetch"); }, (e) => e instanceof TypeError || e.name === "TypeError"],
    };
    for (const [name, [impl, ok]] of Object.entries(cases)) {
      fetchImpl = impl;
      let value = "resolved";
      try {
        value = await coach.studyGuide(req, { bridge: PIN });
      } catch (e) {
        value = e;
      }
      outcomes.push(value);
      check(name, value instanceof Error && ok(value), value instanceof Error ? value.message : "resolved to " + JSON.stringify(value).slice(0, 80));
    }
    check("no failure ever resolves to a guide", outcomes.every((v) => v instanceof Error));
  });

  await test("initCoach records the probed config", async () => {
    fetchImpl = async () => ({ json: async () => ({ ok: true, auth: true, who: "student-1", role: "student", methods: ["chat", "studyGuide"] }) });
    const brain = await globalThis.FA.initCoach();
    const h = globalThis.FA.bridgeHealth || {};
    check("a passing probe keeps the url and code it checked", brain === "claude" && h.bridge && h.bridge.url === "https://coach.example.test" && h.bridge.token === "test-code", JSON.stringify(h.bridge));
    check("the probed config matches the probe's sig", h.sig === globalThis.FA.bridgeSig(h.bridge && h.bridge.url, h.bridge && h.bridge.token));
  });

  await test("MockCoach.studyGuide refuses", async () => {
    let code = "";
    try {
      await new globalThis.FA.MockCoach().studyGuide(built.request);
    } catch (e) {
      code = e.code;
    }
    check("MockCoach.studyGuide rejects with code no-coach", code === "no-coach", code);
  });
  globalThis.setTimeout = realSetTimeout;

  /* ------------------ optional: the real server rules ------------------ */

  const py = process.env.FA_LEARNING_PY;
  if (!py) {
    console.log("  SKIP contract (set FA_LEARNING_PY)");
  } else {
    await test("server contract", () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fa-contract-"));
      const outOfRange = clone(goodResult(sources));
      outOfRange.concepts[0].refs[0].end = sources[0].end + 1;
      fs.writeFileSync(path.join(dir, "in.json"), JSON.stringify({ request: built.request, good: goodResult(sources), bad: outOfRange }));
      const script = [
        "import importlib.util, json, sys",
        "spec = importlib.util.spec_from_file_location('learning', sys.argv[1])",
        "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
        "d = json.load(open(sys.argv[2]))",
        "m.build_study_guide(d['request']); print('build_study_guide: accepted')",
        "srcs = d['request']['learningContext']['sources']",
        "m._validate_study_guide(d['good'], srcs, []); print('_validate_study_guide good: accepted')",
        "try:",
        "    m._validate_study_guide(d['bad'], srcs, []); print('_validate_study_guide bad: ACCEPTED')",
        "except ValueError as e:",
        "    print('_validate_study_guide bad: rejected', e)",
      ].join("\n");
      const run = spawnSync(process.env.FA_PYTHON || "python3", ["-I", "-c", script, py, path.join(dir, "in.json")], { encoding: "utf8" });
      fs.rmSync(dir, { recursive: true, force: true });
      const out = (run.stdout || "") + (run.stderr || "");
      console.log(out.trim().split("\n").map((l) => "    contract: " + l).join("\n"));
      check("contract: build_study_guide accepts buildRequest output", /build_study_guide: accepted/.test(out));
      check("contract: _validate_study_guide accepts the good fixture", /good: accepted/.test(out));
      check("contract: _validate_study_guide rejects the out-of-range ref", /bad: rejected/.test(out));
    });
  }

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
