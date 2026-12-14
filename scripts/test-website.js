/**
 * scripts/test-website.js - Boots website/index.html in jsdom with a fake
 * chrome.storage, fake Web Locks and a stubbed fetch (never a real network
 * call), then checks Home, Study (gates, preview, making, saving), the guide
 * reader, the R1 "switched assignment mid-request" case, what the website
 * writes to storage, plus static scans (no HTML-string sinks, no inline
 * script, header comments, Soft Glass token parity with the sidebar).
 * Run: node scripts/test-website.js
 */
const { JSDOM, VirtualConsole } = require("jsdom");
const fs = require("fs");
const path = require("path");
const { webcrypto } = require("node:crypto");
const { TextEncoder, TextDecoder } = require("util");

const ROOT = path.resolve(__dirname, "..");
const WEB = path.join(ROOT, "website");
const HOSTED = "https://coach.example.test";
const HOSTED_SETTINGS = { bridgeUrl: HOSTED, bridgeToken: "test-code" };

const results = [];
const check = (name, ok, detail = "") => {
  results.push([name, !!ok]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : "  -- " + detail}`);
};
const clone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cp = (s) => Array.from(s).length;
const allWrites = []; // every storage write the website made, across all cases

async function test(name, fn) {
  try {
    await fn();
  } catch (e) {
    check(name, false, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e));
  }
}

async function waitFor(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const v = fn();
      if (v) return v;
    } catch {
      /* not there yet */
    }
    await sleep(10);
  }
  return null;
}

/* ---------------------------- fixtures ---------------------------- */

const DAY = 86400000;
const due = (days) => new Date(Date.now() + days * DAY).toISOString();
const EMOJI_TEXT = "😀 Cells make ATP in the mitochondria. ATP stores energy for the cell to use later. It powers muscles.";

function item(id, title, course, days) {
  return { id, title, course, type: "homework", dueDate: due(days), points: 10, url: "https://portal.example.test/" + id, source: "blackbaud" };
}
const A = item("bb-A", "Read chapter 3: cell energy", "Biology Honors", 1);
const B = item("bb-B", "Problem set 7", "Algebra II", 2);
const C = item("bb-C", "Essay outline", "English 10", 3);
const D = item("bb-D", "Lab report", "Chemistry", 0.5);

function filesA() {
  return [
    { id: "file-1", kind: "pdf", title: "Chapter 3 notes.pdf", url: "https://drive.example.test/1", text: EMOJI_TEXT, chars: cp(EMOJI_TEXT), addedAt: 1 },
    { id: "file-2", kind: "doc", title: "Worksheet", url: "https://drive.example.test/2", text: "Glycolysis splits glucose into two pyruvate molecules.", chars: 54, addedAt: 2 },
  ];
}
function baseSeed({ settings = HOSTED_SETTINGS, fetchedAt = Date.now(), items = [A, B, C, D], meta } = {}) {
  const seed = {
    assignmentsCache: { items, fetchedAt, source: "blackbaud" },
    assignmentMeta: meta || { [A.id]: { files: filesA() }, [D.id]: { done: true, doneAt: Date.now() } },
    sessions: [],
  };
  if (settings) seed.settings = settings;
  return seed;
}

/** A valid studyGuide result for whatever sources the website sent. */
function resultFor(request, over = {}) {
  const s = request.learningContext.sources[0];
  const ref = { sourceId: s.sourceId, version: s.version, page: null, start: s.start, end: s.start + 6 };
  return {
    title: "Cell energy",
    objectives: ["Explain what ATP does", "Say where ATP is made"],
    concepts: [
      {
        id: "c1",
        title: "ATP stores energy",
        explanation: "ATP is how cells store energy. It is made in the mitochondria. Cells spend it to do work like moving muscles. That is why you get tired when you run out. The cell keeps making more of it all day long, so the supply never runs dry while you eat and breathe.",
        workedExample: "Hypothetical: a phone battery stores charge for later.",
        recallQuestions: [{ question: "Where is ATP made?", answer: "In the mitochondria.", refs: [ref] }],
        refs: [ref],
        targetIds: [],
      },
      {
        id: "c2",
        title: "Glycolysis",
        explanation: "Glycolysis splits glucose.",
        workedExample: "Hypothetical: cutting a sandwich in half.",
        recallQuestions: [{ question: "What does glycolysis split?", answer: "Glucose.", refs: [ref] }],
        refs: [ref],
        targetIds: [],
      },
    ],
    coverageGaps: ["Photosynthesis"],
    ...over,
  };
}
const envelope = (req, result) => ({ ok: true, result: { requestId: req.requestId, inputRevision: req.inputRevision, result } });

/* ----------------------------- harness ----------------------------- */

function makeChrome(seed, { failSet, failKeys } = {}) {
  const store = clone(seed) || {};
  const listeners = [];
  const writes = [];
  const emit = (changes) => setTimeout(() => listeners.forEach((fn) => fn(changes, "local")), 0);
  const local = {
    async get(keys) {
      if (keys == null && failKeys) throw new Error("couldn't list keys");
      if (keys == null) return clone(store);
      if (typeof keys === "string") return keys in store ? { [keys]: clone(store[keys]) } : {};
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => k in store).map((k) => [k, clone(store[k])]));
      return Object.fromEntries(Object.keys(keys).map((k) => [k, k in store ? clone(store[k]) : keys[k]]));
    },
    async set(obj) {
      const ks = Object.keys(obj);
      writes.push(["set", ks]);
      allWrites.push(...ks);
      if (failSet && failSet(obj)) throw new Error("QUOTA_BYTES quota exceeded");
      const changes = {};
      for (const k of ks) {
        changes[k] = { oldValue: clone(store[k]), newValue: clone(obj[k]) };
        store[k] = clone(obj[k]);
      }
      emit(changes);
    },
    async remove(k) {
      const ks = Array.isArray(k) ? k : [k];
      writes.push(["remove", ks]);
      allWrites.push(...ks);
      const changes = {};
      for (const x of ks) {
        changes[x] = { oldValue: clone(store[x]) };
        delete store[x];
      }
      emit(changes);
    },
  };
  return {
    store,
    writes,
    chrome: {
      storage: { local, onChanged: { addListener: (fn) => listeners.push(fn) } },
      runtime: { id: "test", getURL: (p) => "chrome-extension://test/" + p },
    },
    /** A removal made by someone else (another tab): not counted as a website write. */
    externalRemove(ks) {
      const changes = {};
      for (const k of ks) {
        changes[k] = { oldValue: clone(store[k]) };
        delete store[k];
      }
      emit(changes);
    },
    /** A write made by someone else (the sidebar): not counted as a website write. */
    external(obj) {
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { oldValue: clone(store[k]), newValue: clone(v) };
        store[k] = clone(v);
      }
      emit(changes);
    },
  };
}

/** Stubbed fetch: only the hosted coach answers; /coach goes to `coach(body)`. */
function makeFetch({ methods = ["chat", "practiceTest", "studyGuide"], coach, otherHealthHold } = {}) {
  const calls = [];
  let liveMethods = methods;
  const fn = async (url, init) => {
    const u = String(url);
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, body, headers: (init && init.headers) || {} });
    // otherHealthHold keeps another server's health check pending (a probe still in flight).
    if (!u.startsWith(HOSTED) && u.endsWith("/health") && otherHealthHold) await otherHealthHold;
    if (!u.startsWith(HOSTED)) throw new TypeError("Failed to fetch");
    if (u.endsWith("/health")) return { ok: true, status: 200, json: async () => ({ ok: true, auth: true, who: "student-1", role: "student", methods: liveMethods }) };
    if (u.endsWith("/coach")) {
      const out = await (coach || ((b) => envelope(b.payload, resultFor(b.payload))))(body);
      return { ok: true, status: 200, json: async () => out };
    }
    throw new TypeError("Failed to fetch");
  };
  return {
    fn,
    calls,
    coachCalls: () => calls.filter((c) => c.url.endsWith("/coach")),
    /** The server changes what it offers (e.g. a chat-only server). */
    setMethods: (m) => {
      liveMethods = m;
    },
  };
}

function fakeLocks() {
  const names = [];
  let chain = Promise.resolve();
  return {
    names,
    request(name, cb) {
      names.push(name);
      const run = chain.then(() => cb({ name }));
      chain = run.catch(() => {});
      return run;
    },
  };
}

async function boot({ seed = baseSeed(), fetch = makeFetch(), failSet, failKeys, confirmValue = true, hash = "", digestGate } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail?.stack || e.message)));
  vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));
  const harness = makeChrome(seed, { failSet, failKeys });
  const locks = fakeLocks();
  const spy = { prints: 0, scrolls: [], confirms: [], confirmValue };
  const html = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
  const dom = new JSDOM(html, {
    url: "chrome-extension://test/website/index.html" + hash,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.chrome = harness.chrome;
      // digestGate holds SHA-256 (the hashing step) until the test releases it.
      const crypto = digestGate
        ? {
            getRandomValues: (a) => webcrypto.getRandomValues(a),
            randomUUID: () => webcrypto.randomUUID(),
            subtle: { digest: async (alg, data) => { await digestGate; return webcrypto.subtle.digest(alg, data); } },
          }
        : webcrypto;
      Object.defineProperty(window, "crypto", { value: crypto });
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.fetch = fetch.fn;
      Object.defineProperty(window.navigator, "locks", { value: locks, configurable: true });
      window.print = () => { spy.prints += 1; };
      window.confirm = (msg) => { spy.confirms.push(msg); return spy.confirmValue; };
      window.Element.prototype.scrollIntoView = function scrollIntoView() { spy.scrolls.push(this); };
    },
  });
  const { window } = dom;
  const srcs = [...window.document.querySelectorAll("script[src]")].map((s) => s.getAttribute("src"));
  for (const src of srcs) {
    try {
      window.eval(fs.readFileSync(path.join(WEB, src), "utf8"));
    } catch (e) {
      errors.push(`while loading ${src}: ${e.stack}`);
    }
  }
  if (window.FA && window.FA.site) {
    await window.FA.site.ready;
    await window.FA.site.coachReady;
  }
  await sleep(20);
  const doc = window.document;
  return {
    window,
    doc,
    harness,
    fetch,
    locks,
    spy,
    errors,
    $: (sel) => doc.querySelector(sel),
    $$: (sel) => [...doc.querySelectorAll(sel)],
    text: (sel) => (doc.querySelector(sel) ? doc.querySelector(sel).textContent : ""),
    click: (sel) => {
      const el = typeof sel === "string" ? doc.querySelector(sel) : sel;
      if (!el) throw new Error("no element " + sel);
      el.click();
    },
    pick: (id) => {
      const s = doc.querySelector("#study-pick");
      s.value = id;
      s.dispatchEvent(new window.Event("change", { bubbles: true }));
    },
    guideKeys: () => Object.keys(harness.store).filter((k) => k.startsWith("fa-guide:")),
    close: () => window.close(),
  };
}

/** Home → Study for an assignment, then through the preview to Send. */
async function openStudy(t, id) {
  t.window.FA.site.go("study", { assignmentId: id });
  await sleep(20);
}

/* ------------------------------ cases ------------------------------ */

(async () => {
  await test("page loads", async () => {
    const t = await boot();
    check("page loads with no jsdom or console errors", t.errors.length === 0, t.errors.join(" || ").slice(0, 400));
    check("three tabs", ["#tab-home", "#tab-study", "#tab-coach"].every((s) => t.$(s)) && t.$$("[data-tab]").length === 3);
    check("Home is the default view", t.$("#view-home").classList.contains("active"));
    t.click("#tab-coach");
    await sleep(20);
    check("Coach tab shows its view", t.$("#view-coach").classList.contains("active") && !t.$("#view-home").classList.contains("active"));
    check("Coach view shows the placeholder copy", t.text("#view-coach").includes("Coach chat is coming here soon. For now, use the chat in the sidebar."));
    t.close();
  });

  await test("Home", async () => {
    const t = await boot();
    check("Home says Hey there", t.text("#home-greeting").includes("Hey there"));
    const titles = t.$$(".due-item .due-title").map((e) => e.textContent);
    check("Home lists the top 3 ranked items, done item excluded", titles.length === 3 && !titles.includes(D.title) && titles[0] === A.title, titles.join(" | "));
    check("each item has Study this", t.$$(".due-item .study-this").length === 3 && t.$(".study-this").textContent.includes("Study this"));
    check("due meta shows course and a due label", t.text(".due-item .due-meta").includes("Biology Honors") && /Due/.test(t.text(".due-item .due-meta")));
    t.click(`.study-this[data-id="${A.id}"]`);
    await sleep(20);
    check("Study this opens Study", t.$("#view-study").classList.contains("active"));
    check("Study has the assignment picked", t.$("#study-pick") && t.$("#study-pick").value === A.id);
    t.close();
  });

  await test("Home empty and stale", async () => {
    const t = await boot({ seed: { settings: HOSTED_SETTINGS } });
    check("no cache says to open the sidebar on the school portal first", /Open the sidebar on your school portal first/.test(t.text("#home-note")), t.text("#home-note"));
    check("no cache shows no items", t.$$(".due-item").length === 0);
    t.close();
    const s = await boot({ seed: baseSeed({ fetchedAt: Date.now() - 2 * DAY }) });
    check("a 2-day-old cache says when the list is from", /This list is from/.test(s.text("#home-note")), s.text("#home-note"));
    s.close();
  });

  await test("Study gate: no coach, then settings change", async () => {
    const f = makeFetch();
    const t = await boot({ seed: baseSeed({ settings: null }), fetch: f });
    await openStudy(t, A.id);
    check("no coach: connect message", t.text("#study-status").includes("Connect the coach in the sidebar first (⚙ → coach server)"), t.text("#study-status"));
    check("no coach: no Make my guide button", !t.$("#make-guide"));
    check("no coach: no /coach request", f.coachCalls().length === 0);
    t.harness.external({ settings: HOSTED_SETTINGS });
    await sleep(20);
    await t.window.FA.site.coachReady;
    const btn = await waitFor(() => t.$("#make-guide"));
    check("settings change re-inits the coach and Make my guide appears", !!btn && t.window.FA.coachBrain === "claude");
    check("still no /coach request", f.coachCalls().length === 0);
    t.close();
  });

  await test("Study: no files", async () => {
    const t = await boot();
    await openStudy(t, B.id);
    check("assignment without files says Add files", t.text("#view-study").includes("Add files in the sidebar first (📎)"), t.text("#study-status"));
    check("no Make my guide without files", !t.$("#make-guide"));
    t.close();
  });

  await test("Study: make, save and read a guide", async () => {
    const f = makeFetch();
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    check("Make my guide shows the preview", !!t.$("#preview"));
    const rows = t.$$("#preview .source-row");
    check("preview lists both files", rows.length === 2 && rows[0].querySelector(".source-name").textContent.includes("Chapter 3 notes.pdf"));
    check("preview rows show about N characters", rows.every((r) => /about [\d,]+ characters/.test(r.querySelector(".source-chars").textContent)), rows.map((r) => r.querySelector(".source-chars").textContent).join(" | "));
    check("preview rows have ticked checkboxes", rows.every((r) => r.querySelector("input[type=checkbox]").checked));
    check("preview total", /About [\d,]+ characters in all/.test(t.text("#preview-total")), t.text("#preview-total"));
    check("preview says what is sent", t.text("#preview").includes("We'll send these files to your coach"));
    t.click("#send-guide");
    check("Send shows Making your guide…", t.text("#study-status").includes("Making your guide…"), t.text("#study-status"));
    const guide = await waitFor(() => t.$("#guide"));
    check("reader opens after the guide is made", !!guide);
    check("one /coach request with method studyGuide", f.coachCalls().length === 1 && f.coachCalls()[0].body.method === "studyGuide");
    const keys = t.guideKeys();
    const idx = t.harness.store["fa-guides-index"] || {};
    check("guide saved under fa-guide:<id>", keys.length === 1 && idx[keys[0].slice("fa-guide:".length)]);
    const entry = idx[keys[0] && keys[0].slice("fa-guide:".length)] || {};
    check("index entry is for assignment A", entry.assignmentId === A.id && entry.assignmentTitle === A.title);
    check("guide save used the fa-guides lock", t.locks.names.includes("fa-guides"));
    check("reader shows the title", t.text("#guide .guide-title") === "Cell energy");
    check("reader shows objectives", t.$$("#guide .objectives li").map((l) => l.textContent).join("|") === "Explain what ATP does|Say where ATP is made");
    check("reader shows concept titles", t.$$("#guide .concept-title").map((l) => l.textContent).join("|") === "ATP stores energy|Glycolysis");
    check("no errors during the flow", t.errors.length === 0, t.errors.join(" || ").slice(0, 300));
    t.close();
  });

  await test("R1: switching assignments mid-request", async () => {
    let release;
    const f = makeFetch({ coach: (body) => new Promise((res) => { release = () => res(envelope(body.payload, resultFor(body.payload))); }) });
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => release);
    t.pick(B.id);
    await sleep(10);
    release();
    const idxEntry = await waitFor(() => Object.values(t.harness.store["fa-guides-index"] || {})[0]);
    check("guide saved under the assignment it was made for", idxEntry && idxEntry.assignmentId === A.id && idxEntry.assignmentTitle === A.title, JSON.stringify(idxEntry));
    const g = t.harness.store[t.guideKeys()[0]] || {};
    check("guide record keeps A", g.assignmentId === A.id && g.assignmentTitle === A.title);
    check("picker still shows B", t.$("#study-pick").value === B.id);
    const ready = await waitFor(() => /is ready/.test(t.text("#study-status")));
    check("status offers to open the ready guide", ready && [...t.$("#study-status").querySelectorAll("button")].some((b) => /Open/.test(b.textContent)), t.text("#study-status"));
    check("no reader opened over B", !t.$("#guide"));
    t.close();
  });

  await test("Study: server rejection", async () => {
    const sentence = "Selected material is too large. Narrow the sources and try again.";
    const f = makeFetch({ coach: () => ({ error: sentence }) });
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    const shown = await waitFor(() => t.text("#study-status").includes(sentence));
    check("server sentence is shown plainly", !!shown, t.text("#study-status"));
    check("nothing saved on rejection", t.guideKeys().length === 0 && !t.harness.store["fa-guides-index"]);
    check("no reader on rejection", !t.$("#guide"));
    t.close();
  });

  /* ------------------------- Task 2: preview ------------------------- */

  const totalOf = (t) => Number((t.text("#preview-total").match(/[\d,]+/) || ["0"])[0].replace(/,/g, ""));

  await test("preview: untick and limits", async () => {
    const f = makeFetch();
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    const before = totalOf(t);
    t.click(t.$$("#preview .source-row input[type=checkbox]")[1]);
    await sleep(10);
    const after = totalOf(t);
    check("unticking a file lowers the total", after > 0 && after < before, `${before} -> ${after}`);
    check("unticked row says Not sent", /Not sent/.test(t.$$("#preview .source-row")[1].textContent));
    t.click("#send-guide");
    await waitFor(() => t.$("#guide"));
    const payload = f.coachCalls()[0] && f.coachCalls()[0].body.payload;
    check("only ticked files are sent", payload && payload.learningContext.sources.length === 1 && payload.payload.sourceIds.join(",") === "file-1", payload ? payload.payload.sourceIds.join(",") : "no call");
    t.close();

    const nine = Array.from({ length: 9 }, (_, i) => ({ id: `n${i}`, title: `Notes ${i + 1}`, text: `Notes number ${i + 1} about cells.` }));
    const u = await boot({ seed: baseSeed({ meta: { [A.id]: { files: nine } } }) });
    await openStudy(u, A.id);
    u.click("#make-guide");
    await sleep(10);
    const boxes = u.$$("#preview .source-row input[type=checkbox]");
    check("with 9 files only 8 start ticked", boxes.length === 9 && boxes.filter((b) => b.checked).length === 8 && !boxes[8].checked);
    check("no 8-file warning before ticking a 9th", !u.$$("#preview .gate").some((p) => !p.hidden) && u.$("#send-guide").disabled === false);
    u.click(boxes[8]);
    await sleep(10);
    check("ticking a 9th disables Send", u.$("#send-guide").disabled === true);
    const warnShown = () => u.$$("#preview .gate").some((p) => !p.hidden && p.textContent === "Pick up to 8 files.");
    check("ticking a 9th says Pick up to 8 files.", warnShown(), u.text("#preview"));
    for (const b of u.$$("#preview .source-row input[type=checkbox]")) if (b.checked) u.click(b);
    await sleep(10);
    check("none ticked disables Send", u.$("#send-guide").disabled === true && u.$$("#preview .source-row input:checked").length === 0);
    u.close();
  });

  await test("double click sends once", async () => {
    const f = makeFetch();
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    const send = t.$("#send-guide");
    send.click();
    send.click();
    await waitFor(() => t.$("#guide"));
    await sleep(20);
    check("double-clicking Send makes one /coach request", f.coachCalls().length === 1, String(f.coachCalls().length));
    t.close();
  });

  /* -------------------------- Task 2: reader -------------------------- */

  await test("reader", async () => {
    const t = await boot();
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => t.$("#guide"));
    const card = t.$("#guide .concept");
    check("Try first holds the recall question", card.querySelector(".try-first .recall .recall-q").textContent === "Where is ATP made?" && /Try first/.test(card.querySelector(".try-first").textContent));
    const answer = card.querySelector(".answer");
    check("answer hidden until Show answer", answer.hidden === true && card.querySelector(".show-answer").textContent === "Show answer");
    t.click(card.querySelector(".show-answer"));
    check("Show answer reveals it and reads Hide answer", answer.hidden === false && answer.textContent === "In the mitochondria." && card.querySelector(".show-answer").textContent === "Hide answer");
    const full = card.querySelector(".full");
    check("long explanation: .full hidden until More", full && full.hidden === true && card.querySelector(".more") && card.querySelector(".more").textContent === "More");
    t.click(card.querySelector(".more"));
    check("More shows the full explanation", full.hidden === false && card.querySelector(".more").textContent === "Less");
    const ex = card.querySelector(".example");
    check("example hidden until Example", ex.hidden === true && card.querySelector(".example-btn").textContent === "Example");
    t.click(card.querySelector(".example-btn"));
    check("Example shows the worked example", ex.hidden === false && ex.textContent.includes("phone battery"));
    const key = t.guideKeys()[0];
    const g = t.harness.store[key];
    const want = t.window.FA.studyGuide.resolveRef(g.result.concepts[0].refs[0], g.sources);
    const src = card.querySelector(".sources li");
    check("sources show the file name", src && src.querySelector(".source-file").textContent === "Chapter 3 notes.pdf");
    check("sources quote the excerpt (emoji safe)", want === "😀 Cell" && src.querySelector(".quote").textContent === `“${want}”`, src ? src.querySelector(".quote").textContent : "none");
    check("gaps read Your files didn't cover", t.text("#guide .gaps") === "Your files didn't cover: Photosynthesis", t.text("#guide .gaps"));
    const chips = t.$$("#guide .concept-chip");
    check("one chip per concept", chips.length === 2 && chips[1].textContent === "Glycolysis");
    t.click(chips[1]);
    check("a chip scrolls to its card", t.spy.scrolls.length === 1 && t.spy.scrolls[0] === t.$$("#guide .concept")[1]);
    t.click("#print-guide");
    check("Print / Save as PDF calls print once", t.spy.prints === 1 && /Print/.test(t.text("#print-guide")));
    t.spy.confirmValue = false;
    t.click("#delete-guide");
    await sleep(20);
    check("Delete with confirm false keeps the guide", t.guideKeys().length === 1 && !!t.$("#guide") && t.spy.confirms.includes("Delete this guide?"));
    t.spy.confirmValue = true;
    t.click("#delete-guide");
    await waitFor(() => !t.$("#guide"));
    check("Delete removes the key and index entry", t.guideKeys().length === 0 && Object.keys(t.harness.store["fa-guides-index"] || {}).length === 0);
    check("Delete returns to the list", !t.$("#guide") && !!t.$("#study-pick"));
    check("remove used the fa-guides lock", t.locks.names.length >= 2 && t.locks.names.every((n) => n === "fa-guides"));
    t.close();
  });

  function seededGuide({ guideId, assignmentId, assignmentTitle, createdAt, title, course = "Biology Honors" }) {
    const source = { sourceId: "file-1", version: "0123456789abcdef", page: null, start: 0, end: cp(EMOJI_TEXT), text: EMOJI_TEXT };
    return {
      schemaVersion: 1,
      guideId,
      revision: 1,
      assignmentId,
      assignmentTitle,
      course,
      createdAt,
      requestId: "sg-seed",
      topic: assignmentTitle,
      scope: { courseRef: course, schoolYearRef: "2026-2027" },
      preferences: { format: "conciseText", detail: "standard", practiceFirst: true, freeText: "" },
      sources: [source],
      sourceNames: { "file-1": "Chapter 3 notes.pdf" },
      result: resultFor({ learningContext: { sources: [source] } }, { title }),
    };
  }
  function withGuides(seed, guides, extraIndex = {}) {
    seed["fa-guides-index"] = { ...extraIndex };
    for (const g of guides) {
      seed["fa-guide:" + g.guideId] = g;
      seed["fa-guides-index"][g.guideId] = { assignmentId: g.assignmentId, assignmentTitle: g.assignmentTitle, course: g.course, title: g.result.title, createdAt: g.createdAt, bytes: 1000 };
    }
    return seed;
  }

  await test("saved guides", async () => {
    const gA = seededGuide({ guideId: "g-a", assignmentId: A.id, assignmentTitle: A.title, createdAt: 3000, title: "Guide for A" });
    const gD = seededGuide({ guideId: "g-done", assignmentId: D.id, assignmentTitle: D.title, createdAt: 2000, title: "Guide for done work" });
    const gZ = seededGuide({ guideId: "g-gone", assignmentId: "bb-Z", assignmentTitle: "Old quiz", createdAt: 1000, title: "Guide for a dropped assignment" });
    const missing = { "g-missing": { assignmentId: "bb-Y", assignmentTitle: "Lost", course: "", title: "Lost guide", createdAt: 500, bytes: 10 } };
    const t = await boot({ seed: withGuides(baseSeed(), [gA, gD, gZ], missing) });
    await openStudy(t, A.id);
    await waitFor(() => t.$$("#saved-guides .saved-guide").length === 4);
    const ids = t.$$("#saved-guides .saved-guide").map((r) => r.dataset.id);
    check("saved list shows every index entry, newest first", ids.join(",") === "g-a,g-done,g-gone,g-missing", ids.join(","));
    check("saved guides come before Make a study guide", t.$("#saved-guides").compareDocumentPosition(t.$("#study-pick")) === t.window.Node.DOCUMENT_POSITION_FOLLOWING);
    check("each saved row has Open and Delete", t.$$("#saved-guides .saved-guide").every((r) => r.querySelector(".open-guide") && r.querySelector(".delete-guide")));
    t.click('.open-guide[data-id="g-gone"]');
    await waitFor(() => t.$("#guide"));
    check("a guide for an assignment gone from the cache opens", t.text("#guide .guide-title") === "Guide for a dropped assignment");
    t.click("#guide-back");
    await waitFor(() => t.$$("#saved-guides .saved-guide").length === 4);
    t.click('.open-guide[data-id="g-done"]');
    await waitFor(() => t.$("#guide"));
    check("a guide for done work opens", t.text("#guide .guide-title") === "Guide for done work");
    t.click("#guide-back");
    await waitFor(() => t.$$("#saved-guides .saved-guide").length === 4);
    t.click('.open-guide[data-id="g-missing"]');
    await waitFor(() => /Couldn't open this guide/.test(t.text("#study-status")));
    check("a missing record says Couldn't open this guide.", /Couldn't open this guide\./.test(t.text("#study-status")) && !t.$("#guide"));
    t.click('.delete-guide[data-id="g-gone"]');
    await waitFor(() => !(t.harness.store["fa-guides-index"] || {})["g-gone"]);
    check("Delete in the list removes that guide", !("fa-guide:g-gone" in t.harness.store) && !t.harness.store["fa-guides-index"]["g-gone"] && t.spy.confirms.includes("Delete this guide?"));
    t.close();
  });

  await test("save failure", async () => {
    const t = await boot({ failSet: (obj) => Object.keys(obj).some((k) => k.startsWith("fa-guide:")) });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => t.$("#guide"));
    check("the guide stays on screen when saving fails", t.text("#guide .guide-title") === "Cell energy");
    check("save warning says so with the storage-full reason", t.text("#save-warning").includes("Made your guide but couldn't save it.") && t.text("#save-warning").includes("Storage is full"), t.text("#save-warning"));
    check("nothing saved", t.guideKeys().length === 0);
    t.close();
  });

  await test("old coach server", async () => {
    const f = makeFetch({ methods: ["chat", "practiceTest"] });
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    check("server without studyGuide says it can't make study guides", t.text("#study-status").includes("This coach server can't make study guides. Switch to the hosted coach in the sidebar (⚙ → coach server)."), t.text("#study-status"));
    check("no Make my guide and no /coach request", !t.$("#make-guide") && f.coachCalls().length === 0);
    t.close();
  });

  await test("XSS fixture renders as text", async () => {
    const IMG = '<img src=x onerror="window.__pwned=1">';
    const SCRIPT = "<script>window.__pwned=2</script>";
    const BAD = `${IMG} ${SCRIPT}`;
    const xssFiles = [{ id: "file-x", kind: "doc", title: `Notes ${IMG}`, text: `${SCRIPT} Cells make ATP. ${IMG}`, chars: 80, addedAt: 1 }];
    const coach = (body) => {
      const req = body.payload;
      const s = req.learningContext.sources[0];
      const ref = { sourceId: s.sourceId, version: s.version, page: null, start: s.start, end: s.end };
      return envelope(req, {
        title: `Title ${BAD}`,
        objectives: [`Objective ${BAD}`],
        concepts: [{ id: "c1", title: `Concept ${BAD}`, explanation: `Explain ${BAD}`, workedExample: `Example ${BAD}`, recallQuestions: [{ question: `Q ${BAD}`, answer: `A ${BAD}`, refs: [ref] }], refs: [ref], targetIds: [] }],
        coverageGaps: [`Gap ${BAD}`],
      });
    };
    const t = await boot({ seed: baseSeed({ meta: { [A.id]: { files: xssFiles } } }), fetch: makeFetch({ coach }) });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    check("file name with markup shows as text in the preview", t.$$("#preview img, #preview script").length === 0 && t.text("#preview").includes(IMG));
    t.click("#send-guide");
    await waitFor(() => t.$("#guide"));
    await sleep(20);
    const g = t.$("#guide");
    check("reader creates no img or script elements", g && g.querySelectorAll("img, script").length === 0 && t.doc.querySelectorAll("img").length === 0);
    const txt = g ? g.textContent : "";
    check("literal markup is visible as text", txt.includes(`Title ${BAD}`) && txt.includes(`Objective ${BAD}`) && txt.includes(`Concept ${BAD}`) && txt.includes(`Q ${BAD}`) && txt.includes(`Gap ${BAD}`) && txt.includes(SCRIPT));
    check("answer and example text are literal too", txt.includes(`A ${BAD}`) && txt.includes(`Example ${BAD}`) && txt.includes(`Explain ${BAD}`));
    check("no payload ran", t.window.__pwned === undefined);
    check("no model text in attributes", [...g.querySelectorAll("*")].every((n) => [...n.attributes].every((a) => !a.value.includes("<"))));
    t.close();
  });

  await test("print styles", () => {
    const css = fs.readFileSync(path.join(WEB, "website.css"), "utf8");
    check("website.css has an @media print block", /@media\s+print\s*{/.test(css));
  });

  /* ------------- review fix round, 1: the preview is frozen ------------- */

  // Two files of more than 6,000 characters: the preview shows about 6,000 each.
  const bigFiles = () => [
    { id: "big-1", kind: "doc", title: "Big one", text: "Cells make ATP. ".repeat(800), addedAt: 1 },
    { id: "big-2", kind: "doc", title: "Big two", text: "Plants make sugar. ".repeat(700), addedAt: 2 },
  ];
  const STALE = "Your files changed. Check them again.";
  // Visible, not just present: the notice sits hidden in every preview.
  const staleShown = (t) => !!t.$("#preview-stale") && !t.$("#preview-stale").hidden && t.text("#preview-stale").includes(STALE);

  await test("review 1: file removed during the preview", async () => {
    const f = makeFetch();
    const t = await boot({ seed: baseSeed({ meta: { [A.id]: { files: bigFiles() } } }), fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    check("preview shows about 12,000 characters for both files", totalOf(t) === 12000, String(totalOf(t)));
    t.harness.external({ sessions: [] });
    await sleep(30);
    check("an unrelated data change keeps the preview usable", !!t.$("#preview") && t.$("#send-guide").disabled === false && !staleShown(t));
    t.harness.external({ assignmentMeta: { [A.id]: { files: [bigFiles()[0]] } } });
    await waitFor(() => staleShown(t));
    check("removing a file in the sidebar says the files changed", staleShown(t), t.text("#preview"));
    check("removing a file disables Send", t.$("#send-guide") && t.$("#send-guide").disabled === true);
    t.click("#send-guide");
    await sleep(30);
    check("no /coach request after the files changed", f.coachCalls().length === 0, String(f.coachCalls().length));
    check("a Check again button rebuilds the preview", !!t.$("#preview-recheck"));
    t.click("#preview-recheck");
    await sleep(10);
    check("rebuilt preview lists the one remaining file", t.$$("#preview .source-row").length === 1 && !staleShown(t) && t.$("#send-guide").disabled === false);
    const shown = totalOf(t);
    t.click("#send-guide");
    await waitFor(() => f.coachCalls().length === 1);
    const sent = f.coachCalls()[0].body.payload.learningContext.sources;
    check("Send transmits exactly what the rebuilt preview showed", sent.length === 1 && cp(sent[0].text) === shown, `${sent.map((s) => cp(s.text)).join(",")} vs ${shown}`);
    t.close();
  });

  await test("review 1: file text changed during the preview", async () => {
    const f = makeFetch();
    const t = await boot({ seed: baseSeed({ meta: { [A.id]: { files: bigFiles() } } }), fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    const changed = bigFiles();
    changed[1].text = "Totally different notes. ".repeat(600);
    t.harness.external({ assignmentMeta: { [A.id]: { files: changed } } });
    await waitFor(() => staleShown(t));
    check("changed file text says the files changed", staleShown(t), t.text("#preview"));
    check("changed file text disables Send", t.$("#send-guide").disabled === true);
    t.click("#send-guide");
    await sleep(30);
    check("no /coach request after the text changed", f.coachCalls().length === 0);
    t.close();
  });

  /* ------------ review fix round, 2: the pinned coach config ------------ */

  const OLD_SERVER = "This coach server can't make study guides.";

  await test("review 2: server goes chat-only while the preview is open", async () => {
    const f = makeFetch();
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    check("Send starts enabled", t.$("#send-guide").disabled === false);
    f.setMethods(["chat"]);
    t.harness.external({ settings: { ...HOSTED_SETTINGS, bridgeToken: "chat-only-code" } });
    await sleep(20);
    await t.window.FA.site.coachReady;
    await sleep(20);
    check("preview stays open", !!t.$("#preview"));
    check("Send is disabled after the switch", t.$("#send-guide").disabled === true);
    check("the preview says the server can't make guides", t.text("#preview").includes(OLD_SERVER), t.text("#preview"));
    t.click("#send-guide");
    await sleep(30);
    check("no /coach request to the chat-only server", f.coachCalls().length === 0, String(f.coachCalls().length));
    f.setMethods(["chat", "studyGuide"]);
    t.harness.external({ settings: { ...HOSTED_SETTINGS, bridgeToken: "newer-code" } });
    await sleep(20);
    await t.window.FA.site.coachReady;
    await sleep(20);
    check("Send comes back once the new probe passes", t.$("#send-guide").disabled === false && !t.text("#preview").includes(OLD_SERVER));
    t.click("#send-guide");
    await waitFor(() => f.coachCalls().length === 1);
    const call = f.coachCalls()[0];
    check("the request goes to the probed server with the probed code", call && call.url === HOSTED + "/coach" && call.headers["X-FA-Token"] === "newer-code", call ? JSON.stringify(call.headers) : "none");
    t.close();
  });

  await test("review 2: bridge changed while hashing", async () => {
    let releaseDigest;
    let releaseHealth;
    const gate = new Promise((r) => { releaseDigest = r; });
    const hold = new Promise((r) => { releaseHealth = r; });
    const f = makeFetch({ otherHealthHold: hold });
    const t = await boot({ fetch: f, digestGate: gate });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await sleep(10);
    check("job is waiting on hashing", t.text("#study-status").includes("Making your guide…"));
    t.harness.external({ settings: { bridgeUrl: "https://other.example.test", bridgeToken: "other-code" } });
    await sleep(20);
    // Hashing ends while the new server's health check is still pending.
    releaseDigest();
    await sleep(60);
    check("no /coach request to any server before the new probe", f.coachCalls().length === 0, f.coachCalls().map((c) => c.url).join(","));
    releaseHealth();
    await t.window.FA.site.coachReady;
    await sleep(30);
    check("no /coach request to any server", f.coachCalls().length === 0, f.coachCalls().map((c) => c.url).join(","));
    check("nothing saved", t.guideKeys().length === 0);
    check("the student is told to connect the coach", t.text("#study-status").includes("Connect the coach in the sidebar first"), t.text("#study-status"));
    t.close();
  });

  await test("review 2: same server, new code during hashing, then retry", async () => {
    let releaseDigest;
    const gate = new Promise((r) => { releaseDigest = r; });
    const f = makeFetch();
    const t = await boot({ fetch: f, digestGate: gate });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await sleep(10);
    t.harness.external({ settings: { ...HOSTED_SETTINGS, bridgeToken: "second-code" } });
    await sleep(20);
    await t.window.FA.site.coachReady;
    releaseDigest();
    await sleep(60);
    check("a job started under the old code is not sent under the new one", f.coachCalls().length === 0, String(f.coachCalls().length));
    check("the student is told the coach changed", t.text("#study-status").includes("Your coach settings changed."), t.text("#study-status"));
    const retry = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Try again");
    check("Try again is offered once the new probe passed", !!retry);
    if (retry) retry.click();
    await waitFor(() => f.coachCalls().length === 1);
    const call = f.coachCalls()[0];
    check("retry goes to the newly probed config", call && call.headers["X-FA-Token"] === "second-code", call ? JSON.stringify(call.headers) : "none");
    t.close();
  });

  await test("review 2: retry after a switch to a chat-only server", async () => {
    let fail = true;
    const f = makeFetch({ coach: (b) => (fail ? { error: "The coach is busy. Try again." } : envelope(b.payload, resultFor(b.payload))) });
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => t.text("#study-status").includes("The coach is busy."));
    fail = false;
    f.setMethods(["chat"]);
    t.harness.external({ settings: { ...HOSTED_SETTINGS, bridgeToken: "chat-only-code" } });
    await sleep(20);
    await t.window.FA.site.coachReady;
    await sleep(20);
    const retry = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Try again");
    if (retry) retry.click();
    await sleep(30);
    check("no retry reaches a chat-only server", f.coachCalls().length === 1, String(f.coachCalls().length));
    check("the status says the server can't make guides", t.text("#study-status").includes(OLD_SERVER), t.text("#study-status"));
    t.close();
  });

  /* ------------- review fix round, 3 + 4: scoped notices ------------- */

  const filesB = () => [{ id: "b-1", kind: "doc", title: "Problem set notes", text: "Solve for x by moving terms to one side.", addedAt: 1 }];
  const statusButtons = (t) => [...t.$("#study-status").querySelectorAll("button")].map((b) => b.textContent);

  await test("review 3: a retry for A never shows on B", async () => {
    let fail = true;
    const f = makeFetch({ coach: (b) => (fail ? { error: "The coach is busy. Try again." } : envelope(b.payload, resultFor(b.payload))) });
    const t = await boot({ seed: baseSeed({ meta: { [A.id]: { files: filesA() }, [B.id]: { files: filesB() } } }), fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => t.text("#study-status").includes("The coach is busy."));
    check("A's failure offers Try again on A", statusButtons(t).includes("Try again"));
    fail = false;
    t.pick(B.id);
    await sleep(10);
    check("on B, A's Try again is gone", !statusButtons(t).includes("Try again"), statusButtons(t).join(","));
    check("on B, A's error is not shown", !t.text("#study-status").includes("The coach is busy."), t.text("#study-status"));
    t.click("#make-guide");
    await sleep(10);
    check("B's preview has no Try again for A", !!t.$("#preview") && !statusButtons(t).includes("Try again"), statusButtons(t).join(","));
    t.click("#preview-back");
    await sleep(10);
    t.pick(A.id);
    await sleep(10);
    check("back on A, its Try again returns", statusButtons(t).includes("Try again"));
    // The sidebar edits A's file text after the failure. A rebuilt request
    // would carry the new text; the frozen one must not (round 2, item 1).
    const first = f.coachCalls()[0].body.payload;
    const edited = filesA();
    edited[1].text = "Edited after the failure: this text was never approved.";
    t.harness.external({ assignmentMeta: { ...t.harness.store.assignmentMeta, [A.id]: { files: edited } } });
    await sleep(30);
    const retry = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Try again");
    retry.click();
    await waitFor(() => f.coachCalls().length === 2);
    const p = f.coachCalls()[1] && f.coachCalls()[1].body.payload;
    check("Try again resends A's frozen request", p && p.payload.topic === A.title && p.payload.sourceIds.join(",") === "file-1,file-2", p ? p.payload.topic : "none");
    const texts = (x) => JSON.stringify(x.learningContext.sources.map((s) => [s.sourceId, s.start, s.end, s.text]));
    check("Try again resends the exact excerpt texts, not the edited file", p && texts(p) === texts(first) && !JSON.stringify(p).includes("never approved"), p ? texts(p).slice(0, 200) : "none");
    t.close();
  });

  await test("round 2, item 1: a fresh preview retires the old Try again", async () => {
    let fail = true;
    const f = makeFetch({ coach: (b) => (fail ? { error: "The coach is busy. Try again." } : envelope(b.payload, resultFor(b.payload))) });
    const t = await boot({ fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => t.text("#study-status").includes("The coach is busy."));
    check("A's 2-file send failed and offers Try again", f.coachCalls().length === 1 && f.coachCalls()[0].body.payload.learningContext.sources.length === 2 && statusButtons(t).includes("Try again"));
    fail = false;
    // A fresh preview for A, file 2 unticked: the preview says it won't be sent.
    t.click("#make-guide");
    await sleep(10);
    t.click(t.$$("#preview .source-row input[type=checkbox]")[1]);
    await sleep(10);
    check("the fresh preview says file 2 is Not sent", /Not sent/.test(t.$$("#preview .source-row")[1].textContent));
    const old = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Try again");
    check("the old Try again is gone once the fresh preview opens", !old, statusButtons(t).join(","));
    if (old) old.click(); // what Codex did: if it is still there, it sends both files
    await sleep(40);
    const leaked = f.coachCalls().slice(1).some((c) => c.body.payload.learningContext.sources.length === 2);
    check("no request carries the file the preview says won't be sent", !leaked, String(f.coachCalls().length));
    // Back out of the preview: the retired retry doesn't come back.
    if (t.$("#preview-back")) t.click("#preview-back");
    await sleep(10);
    check("after Back, A's old Try again stays retired", !statusButtons(t).includes("Try again"), statusButtons(t).join(","));
    t.close();
  });

  /** Make a guide for A, then switch to B before it lands, so it ends as a notice. */
  async function readyWhileOnB(opts = {}) {
    let release;
    const f = makeFetch({ coach: (body) => new Promise((res) => { release = () => res(envelope(body.payload, resultFor(body.payload))); }) });
    const t = await boot({ fetch: f, ...opts });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => release);
    t.pick(B.id);
    await sleep(10);
    release();
    await waitFor(() => /Your guide for|Made your guide/.test(t.text("#study-status")));
    await sleep(20);
    return t;
  }

  await test("review 4: Delete drops the ready notice", async () => {
    const t = await readyWhileOnB();
    const id = t.guideKeys()[0].slice("fa-guide:".length);
    check("ready notice shows", /is ready/.test(t.text("#study-status")));
    await waitFor(() => t.$(`.delete-guide[data-id="${id}"]`));
    t.click(`.delete-guide[data-id="${id}"]`);
    await waitFor(() => t.guideKeys().length === 0);
    await sleep(30);
    check("deleting the guide drops its ready notice", !/is ready/.test(t.text("#study-status")), t.text("#study-status"));
    t.close();
  });

  await test("review 4: removal in another tab drops the ready notice", async () => {
    const t = await readyWhileOnB();
    const key = t.guideKeys()[0];
    const id = key.slice("fa-guide:".length);
    t.harness.externalRemove([key]);
    await sleep(40);
    check("a removed fa-guide key drops the notice", !/is ready/.test(t.text("#study-status")), t.text("#study-status"));
    t.close();

    const u = await readyWhileOnB();
    const id2 = u.guideKeys()[0].slice("fa-guide:".length);
    const idx = { ...u.harness.store["fa-guides-index"] };
    delete idx[id2];
    u.harness.external({ "fa-guides-index": idx });
    await sleep(40);
    check("an index change without the guide drops the notice", !/is ready/.test(u.text("#study-status")), u.text("#study-status"));
    check("ids differ per run", id !== id2);
    u.close();
  });

  await test("round 2, item 5: a guide deleted while on Home never opens from memory", async () => {
    const t = await readyWhileOnB();
    const key = t.guideKeys()[0];
    const id = key.slice("fa-guide:".length);
    check("the ready notice is up", /is ready/.test(t.text("#study-status")));
    t.click("#tab-home");
    await sleep(20);
    // Another tab deletes the guide and its index entry while Home is showing.
    const idx = { ...t.harness.store["fa-guides-index"] };
    delete idx[id];
    t.harness.externalRemove([key]);
    t.harness.external({ "fa-guides-index": idx });
    await sleep(40);
    t.click("#tab-study");
    await sleep(30);
    check("the notice was dropped while Home was showing", !/is ready/.test(t.text("#study-status")), t.text("#study-status"));
    const open = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Open");
    if (open) open.click();
    await sleep(40);
    check("back on Study, the deleted guide does not open", !t.$("#guide"), t.text("#view-study").slice(0, 200));
    check("the ready notice for it is gone", !/is ready/.test(t.text("#study-status")), t.text("#study-status"));
    t.close();
  });

  await test("round 2, item 5: Open re-checks that the saved guide still exists", async () => {
    const t = await readyWhileOnB();
    const key = t.guideKeys()[0];
    const id = key.slice("fa-guide:".length);
    // Gone without any change event reaching this tab.
    delete t.harness.store[key];
    delete t.harness.store["fa-guides-index"][id];
    const open = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Open");
    check("the stale notice still offers Open", !!open);
    if (open) open.click();
    await sleep(40);
    check("clicking Open does not show the deleted guide", !t.$("#guide"));
    check("it says the guide was deleted", t.text("#study-status").includes("This guide was deleted."), t.text("#study-status"));
    t.close();

    // A guide held only in memory (couldn't save) still opens.
    const u = await readyWhileOnB({ failSet: (obj) => Object.keys(obj).some((k) => k.startsWith("fa-guide:")) });
    const openU = [...u.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Open");
    if (openU) openU.click();
    const shown = await waitFor(() => u.$("#guide"));
    check("an unsaved guide still opens from memory", !!shown && u.text("#save-warning").includes("couldn't save it"));
    u.close();
  });

  await test("round 4: the saved list's Open refuses a record the index no longer lists", async () => {
    const gA = seededGuide({ guideId: "g-list", assignmentId: A.id, assignmentTitle: A.title, createdAt: 3000, title: "Listed guide" });
    const t = await boot({ seed: withGuides(baseSeed(), [gA]) });
    await openStudy(t, A.id);
    await waitFor(() => t.$('.open-guide[data-id="g-list"]'));
    // Index entry gone, record still on disk, and no change event reaches this tab.
    delete t.harness.store["fa-guides-index"]["g-list"];
    check("the record is still on disk", !!t.harness.store["fa-guide:g-list"]);
    t.click('.open-guide[data-id="g-list"]');
    await sleep(40);
    check("saved-list Open does not show an unindexed guide", !t.$("#guide"));
    t.close();
  });

  await test("round 3, item 5: Open refuses a record the index no longer lists", async () => {
    const t = await readyWhileOnB();
    const key = t.guideKeys()[0];
    const id = key.slice("fa-guide:".length);
    // Index entry gone, record still on disk, and no change event reaches this tab.
    delete t.harness.store["fa-guides-index"][id];
    check("the record is still on disk", !!t.harness.store[key]);
    const open = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Open");
    check("the stale notice still offers Open", !!open);
    if (open) open.click();
    await sleep(40);
    check("Open does not show an unindexed guide", !t.$("#guide"));
    check("it says the guide was deleted", t.text("#study-status").includes("This guide was deleted."), t.text("#study-status"));
    t.close();

    // A null placeholder with its index entry still there is refused too.
    const u = await readyWhileOnB();
    const key2 = u.guideKeys()[0];
    u.harness.store[key2] = null;
    const open2 = [...u.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Open");
    if (open2) open2.click();
    await sleep(40);
    check("Open does not show a null placeholder", !u.$("#guide") && u.text("#study-status").includes("This guide was deleted."), u.text("#study-status"));
    u.close();

    // Another tab's Delete arrives as a null record (a tombstone) first.
    const w = await readyWhileOnB();
    w.harness.external({ [w.guideKeys()[0]]: null });
    await sleep(40);
    check("a record overwritten with null drops the ready notice", !/is ready/.test(w.text("#study-status")), w.text("#study-status"));
    w.close();
  });

  await test("review 4: an unsaved guide says so in the notice", async () => {
    const t = await readyWhileOnB({ failSet: (obj) => Object.keys(obj).some((k) => k.startsWith("fa-guide:")) });
    check("notice says it couldn't save right away", /Made your guide for .* but couldn't save it\./.test(t.text("#study-status")) && t.text("#study-status").includes("Storage is full"), t.text("#study-status"));
    check("notice does not claim it is ready", !/is ready/.test(t.text("#study-status")));
    check("the unsaved guide can still be opened", statusButtons(t).includes("Open"));
    t.close();
  });

  /* ------------- review fix round, 5 + 7: storage hygiene ------------- */

  await test("review 5: website start sweeps orphan guides", async () => {
    const seed = baseSeed();
    seed["fa-guide:orphan-1"] = { guideId: "orphan-1", pad: "x".repeat(1000) };
    const t = await boot({ seed });
    await waitFor(() => !("fa-guide:orphan-1" in t.harness.store));
    check("an unindexed guide key is removed when the website opens", !("fa-guide:orphan-1" in t.harness.store));
    check("the start sweep used the fa-guides lock", t.locks.names.includes("fa-guides"));
    check("the sweep leaves other keys alone", !!t.harness.store.assignmentMeta && !!t.harness.store.assignmentsCache);
    t.close();
  });

  await test("review 7: a damaged saved guide never crashes the reader", async () => {
    const seed = baseSeed();
    seed["fa-guide:broken"] = { guideId: "broken", result: {}, sources: [] };
    seed["fa-guides-index"] = { broken: { assignmentId: A.id, assignmentTitle: A.title, course: A.course, title: "Broken guide", createdAt: 10, bytes: 50 } };
    const t = await boot({ seed });
    await openStudy(t, A.id);
    await waitFor(() => t.$('.open-guide[data-id="broken"]'));
    t.click('.open-guide[data-id="broken"]');
    await waitFor(() => /This guide is damaged/.test(t.text("#study-status")));
    check("opening it says This guide is damaged", /This guide is damaged/.test(t.text("#study-status")), t.text("#study-status"));
    check("no reader and no page errors", !t.$("#guide") && t.errors.length === 0, t.errors.join(" || ").slice(0, 300));
    check("the damaged notice offers Delete", statusButtons(t).includes("Delete"));
    const del = [...t.$("#study-status").querySelectorAll("button")].find((b) => b.textContent === "Delete");
    del.click();
    await waitFor(() => !("fa-guide:broken" in t.harness.store));
    check("Delete removes the damaged guide", !("fa-guide:broken" in t.harness.store) && !(t.harness.store["fa-guides-index"] || {}).broken);
    await sleep(30);
    check("the damaged notice goes away after Delete", !/This guide is damaged/.test(t.text("#study-status")), t.text("#study-status"));
    t.close();
  });

  await test("round 2, item 3: saved guides can't be checked, so the guide stays on screen unsaved", async () => {
    const f = makeFetch();
    const t = await boot({ fetch: f, failKeys: true });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    const guide = await waitFor(() => t.$("#guide"));
    check("the guide is shown", !!guide);
    check("it says it couldn't save, and why", t.text("#save-warning") === "Made your guide but couldn't save it. Couldn't check your saved guides. Try again.", t.text("#save-warning"));
    check("nothing was saved", t.guideKeys().length === 0 && !t.harness.store["fa-guides-index"]);
    t.close();
  });

  /* --------------- review fix round, 6: email redaction --------------- */

  await test("review 6: an email in a file is redacted on the wire", async () => {
    const mail = "ada.teacherson@lakeview.example.test";
    const files = [{ id: "m-1", kind: "doc", title: "Syllabus", text: `Email ${mail} with questions. Cells make ATP in the mitochondria.`, addedAt: 1 }];
    const f = makeFetch();
    const t = await boot({ seed: baseSeed({ meta: { [A.id]: { files } } }), fetch: f });
    await openStudy(t, A.id);
    t.click("#make-guide");
    await sleep(10);
    t.click("#send-guide");
    await waitFor(() => f.coachCalls().length === 1);
    const body = JSON.stringify(f.coachCalls()[0].body);
    check("the POST body has no email address", !body.includes(mail) && body.includes("[email]"), body.slice(0, 200));
    await waitFor(() => t.$("#guide"));
    const g = t.harness.store[t.guideKeys()[0]] || { sources: [] };
    check("the saved guide keeps the redacted excerpt", g.sources.length === 1 && !g.sources[0].text.includes(mail));
    t.close();
  });

  /* ----------------------------- write log ----------------------------- */

  const bad = allWrites.filter((k) => !(k === "fa-guides-index" || k.startsWith("fa-guide:")));
  check("website writes only fa-guide:* and fa-guides-index", allWrites.length > 0 && bad.length === 0, bad.join(","));

  /* ---------------------------- static scans ---------------------------- */

  await test("static scans", () => {
    const webFiles = fs.readdirSync(WEB).map((f) => path.join(WEB, f));
    const js = webFiles.filter((f) => f.endsWith(".js"));
    const read = (f) => fs.readFileSync(f, "utf8");
    const sinks = [/innerHTML/, /outerHTML/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new\s+Function/];
    const sinkHits = [...js, path.join(ROOT, "lib/study-guide.js")].filter((f) => sinks.some((re) => re.test(read(f))));
    check("no HTML-string sinks, eval or new Function in website JS", js.length >= 4 && sinkHits.length === 0, sinkHits.map((f) => path.basename(f)).join(","));
    const html = read(path.join(WEB, "index.html"));
    const inline = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter((m) => !/\bsrc=/.test(m[1]) || m[2].trim());
    check("index.html has no inline script", inline.length === 0);
    check("index.html has no on* attributes", !/<[^>]+\son[a-z]+\s*=/i.test(html));
    check("no chrome.tabs or chrome.scripting in website JS", js.every((f) => !/chrome\.(tabs|scripting)/.test(read(f))));
    const headed = [...webFiles, path.join(ROOT, "lib/study-guide.js")].filter((f) => /\.(js|css|html)$/.test(f)).filter((f) => {
      const s = read(f);
      if (f.endsWith(".html")) return /^(<!DOCTYPE html>\s*)?<!--/i.test(s);
      return /^\/\*/.test(s);
    });
    check("every new file starts with a header comment", headed.length === webFiles.filter((f) => /\.(js|css|html)$/.test(f)).length + 1);
    check("no em dash in website files", webFiles.every((f) => !read(f).includes("—")));
    const rootVars = (css) => {
      const m = css.match(/:root\s*{([^}]*)}/);
      return Object.fromEntries([...(m ? m[1] : "").matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)].map((x) => [x[1], x[2].trim()]));
    };
    const panel = rootVars(read(path.join(ROOT, "sidepanel/panel.css")));
    const site = rootVars(read(path.join(WEB, "website.css")));
    const diff = Object.keys(panel).filter((k) => site[k] !== panel[k]);
    check("every sidebar :root token is in website.css with the same value", Object.keys(panel).length > 10 && diff.length === 0, diff.join(","));
    const css = read(path.join(WEB, "website.css"));
    check("website.css uses #0b0c14", css.includes("#0b0c14"));
    // Review 9: button labels stay on one line; the title side wraps instead.
    const rule = (sel) => {
      const m = css.match(new RegExp("(^|\\n)" + sel.replace(/\./g, "\\.") + "\\s*{([^}]*)}"));
      return m ? m[2] : "";
    };
    check("buttons keep their label on one line", /white-space:\s*nowrap/.test(rule(".btn")), rule(".btn"));
    check("the Home title side can shrink and wrap", /min-width:\s*0/.test(rule(".due-text")) && /flex:\s*1/.test(rule(".due-text")), rule(".due-text"));
    check("the Study this button never shrinks", /flex:\s*none|flex-shrink:\s*0/.test(rule(".due-item .study-this")), rule(".due-item .study-this"));
    const reduce = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*{([\s\S]*?)\n}/);
    check("reduced motion turns animation and transition off", !!reduce && /animation:\s*none/.test(reduce[1]) && /transition:\s*none/.test(reduce[1]));
  });

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
