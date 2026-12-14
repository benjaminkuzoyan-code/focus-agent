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
        explanation: "ATP is how cells store energy. It is made in the mitochondria. Cells spend it to do work like moving muscles. That is why you get tired when you run out.",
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

function makeChrome(seed, { failSet } = {}) {
  const store = clone(seed) || {};
  const listeners = [];
  const writes = [];
  const emit = (changes) => setTimeout(() => listeners.forEach((fn) => fn(changes, "local")), 0);
  const local = {
    async get(keys) {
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
function makeFetch({ methods = ["chat", "practiceTest", "studyGuide"], coach } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    const u = String(url);
    const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, body });
    if (!u.startsWith(HOSTED)) throw new TypeError("Failed to fetch");
    if (u.endsWith("/health")) return { ok: true, status: 200, json: async () => ({ ok: true, auth: true, who: "student-1", role: "student", methods }) };
    if (u.endsWith("/coach")) {
      const out = await (coach || ((b) => envelope(b.payload, resultFor(b.payload))))(body);
      return { ok: true, status: 200, json: async () => out };
    }
    throw new TypeError("Failed to fetch");
  };
  return { fn, calls, coachCalls: () => calls.filter((c) => c.url.endsWith("/coach")) };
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

async function boot({ seed = baseSeed(), fetch = makeFetch(), failSet, confirmValue = true, hash = "" } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail?.stack || e.message)));
  vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));
  const harness = makeChrome(seed, { failSet });
  const locks = fakeLocks();
  const spy = { prints: 0, scrolls: [], confirms: [] };
  const html = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
  const dom = new JSDOM(html, {
    url: "chrome-extension://test/website/index.html" + hash,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.chrome = harness.chrome;
      Object.defineProperty(window, "crypto", { value: webcrypto });
      window.TextEncoder = TextEncoder;
      window.TextDecoder = TextDecoder;
      window.fetch = fetch.fn;
      Object.defineProperty(window.navigator, "locks", { value: locks, configurable: true });
      window.print = () => { spy.prints += 1; };
      window.confirm = (msg) => { spy.confirms.push(msg); return confirmValue; };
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
    check("no HTML-string sinks, eval or new Function in website JS", js.length >= 5 && sinkHits.length === 0, sinkHits.map((f) => path.basename(f)).join(","));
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
    const reduce = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*{([\s\S]*?)\n}/);
    check("reduced motion turns animation and transition off", !!reduce && /animation:\s*none/.test(reduce[1]) && /transition:\s*none/.test(reduce[1]));
  });

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
