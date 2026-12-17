/**
 * scripts/test-autopsy-gate.js - Prove the paid coach "autopsy" call only runs
 * while the student can see its output: the "Your patterns" fold on the You tab.
 * It also proves the lib/ai.js cache still absorbs repeat refreshes.
 *
 * Why this exists: renderStats used to call FA.coach.autopsy on every
 * refreshAll (boot, refresh button, new session) even if the You tab was never
 * opened, and its only output is the collapsed "Your patterns" fold. That cost
 * a paid call (and daily-cap budget) for lines nobody saw.
 *
 * How it works: boots the REAL working-tree panel in jsdom with a fake coach
 * server and counts outbound POST /coach bodies whose method is "autopsy".
 * Each closed-state step first logs a new session, so a fresh payload would
 * miss the 60-minute cache. That means the cache cannot hide an ungated call.
 *
 * Step 10 proves out-of-order answers: two overlapping autopsy requests where
 * the older one answers last must never overwrite the newer insights.
 *
 * Run: node scripts/test-autopsy-gate.js   (part of npm test)
 */
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "sidepanel/panel.html"), "utf8");
const BRIDGE = "https://coach.example.test";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, step = 25) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch { /* keep polling */ }
    await sleep(step);
  }
  return false;
}

const errors = [];
process.on("unhandledRejection", (reason) => errors.push("unhandledRejection: " + (reason?.stack || reason)));

const results = [];
const check = (name, ok, extra = "") => results.push(`${ok ? "✓" : "✗"} ${name}${extra && !ok ? " — " + extra : ""}`);

/** A finished session i days back, in the shape lib/storage.js documents. */
function makeSession(i) {
  const startedAt = Date.now() - (i + 1) * 86400000 - 30 * 60000;
  return {
    id: "s" + i, assignmentId: "a" + i, title: "Session " + i, course: "Precalculus",
    startedAt, endedAt: startedAt + 25 * 60000, plannedMin: 25, actualMin: 20 + i,
    distractions: i % 3, checkins: [],
  };
}

async function openPanel() {
  const ctx = { store: {}, coach: [], autopsyPlan: new Map(), autopsyAnswered: [] };
  const changeListeners = [];
  const store = ctx.store;
  const emit = (changes) => changeListeners.forEach((fn) => { try { fn(changes, "local"); } catch (e) { errors.push("onChanged: " + e.stack); } });
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === "string") return { [keys]: store[keys] };
          if (Array.isArray(keys)) return Object.fromEntries(keys.map((k) => [k, store[k]]));
          return { ...store };
        },
        async set(obj) {
          const changes = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { oldValue: store[k], newValue: v }]));
          Object.assign(store, obj);
          emit(changes);
        },
        async remove(k) { (Array.isArray(k) ? k : [k]).forEach((x) => delete store[x]); },
      },
      onChanged: { addListener(fn) { changeListeners.push(fn); } },
    },
    permissions: { async request() { return true; }, async getAll() { return { origins: [] }; } },
    tabs: {
      async query() { return []; },
      async create(o) { return { id: 1, url: o.url }; },
      async get() { return { id: 1 }; },
      async move() {},
      async sendMessage() { throw new Error("no tab"); },
      onUpdated: { addListener() {} },
      onActivated: { addListener() {} },
    },
    windows: { async create() { return { id: 2 }; }, async getCurrent() { return { id: 1 }; } },
    runtime: { onMessage: { addListener() {}, removeListener() {} }, async sendMessage() { return {}; }, getManifest: () => JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")), getURL: (p) => "chrome-extension://test/" + p },
    scripting: { async insertCSS() {}, async executeScript() {} },
    identity: { getAuthToken: (o, cb) => cb && cb(undefined) },
    alarms: { create() {}, clear() {} },
  };

  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail?.stack || e.message)));
  vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));
  vc.on("warn", () => {});
  vc.on("log", () => {});

  const json = (body) => ({ ok: true, status: 200, headers: { get: () => "application/json" }, async json() { return body; }, async text() { return JSON.stringify(body); } });

  const dom = new JSDOM(html, {
    url: "chrome-extension://test/sidepanel/panel.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.chrome = chrome;
      window.matchMedia = (media) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} });
      window.fetch = async (url, opts = {}) => {
        const u = String(url);
        const body = typeof opts.body === "string" ? opts.body : "";
        if (u.endsWith("/build.json")) throw new Error("no build.json on the developer checkout");
        if (u.endsWith("/health")) return json({ ok: true, auth: true, who: "amy", role: "student", hosted: true });
        if (u.endsWith("/coach") && opts.method === "POST") {
          const { method, payload } = JSON.parse(body);
          ctx.coach.push({ method, payload });
          if (method === "autopsy") {
            const n = payload.data.sessions.length;
            const plan = ctx.autopsyPlan.get(n);
            if (plan) await sleep(plan.delayMs);
            ctx.autopsyAnswered.push(n);
            return json({ ok: true, result: { insights: [plan ? plan.line : "bridge insight A"] } });
          }
          return json({ ok: false, error: "not mocked" });
        }
        throw new Error("blocked: " + u);
      };
      window.confirm = () => false;
      window.navigator.clipboard = { writeText: async () => {} };
      let lock = Promise.resolve();
      window.navigator.locks = { request(n, work) { const next = lock.then(() => work({ name: n })); lock = next.catch(() => {}); return next; } };
      window.scrollTo = () => {};
    },
  });
  const { window } = dom;
  ctx.window = window;
  ctx.$ = (id) => window.document.getElementById(id);
  window.addEventListener("unhandledrejection", (e) => errors.push("unhandledrejection: " + (e.reason?.stack || e.reason)));

  // Seed storage before any panel code runs.
  const seed = new JSDOM("", { runScripts: "outside-only" }).window;
  seed.eval(fs.readFileSync(path.join(ROOT, "adapters/schema.js"), "utf8"));
  seed.eval(fs.readFileSync(path.join(ROOT, "scripts/fixtures/mock-assignments.js"), "utf8"));
  store.assignmentsCache = { items: await seed.FA.adapters.mock.fetchAssignments(), fetchedAt: Date.now(), source: "blackbaud" };
  store.settings = { bridgeUrl: BRIDGE, bridgeToken: "student-code" };
  store.commitments = [];
  store.sessions = [0, 1, 2, 3].map(makeSession);

  const srcs = [...window.document.querySelectorAll("script[src]")].map((s) => s.getAttribute("src"));
  for (const src of srcs) {
    const file = path.join(ROOT, "sidepanel", src);
    if (!fs.existsSync(file)) throw new Error(`panel.html references ${src} but it is missing`);
    try { window.eval(fs.readFileSync(file, "utf8")); } catch (e) { errors.push(`while loading ${src}: ${e.stack}`); }
  }
  return ctx;
}

(async () => {
  const ctx = await openPanel();
  const { $, window, store } = ctx;
  const autopsyCount = () => ctx.coach.filter((r) => r.method === "autopsy").length;
  let nextIndex = 4;
  const logSession = () => window.chrome.storage.local.set({ sessions: [...store.sessions, makeSession(nextIndex++)] });
  const refresh = async () => {
    $("refresh-btn").click();
    await sleep(50);
    await waitFor(() => !$("refresh-btn").classList.contains("spinning"), 8000);
    await sleep(400);
  };
  const fold = $("autopsy").closest("details"); // not by a new id: this test must run unchanged at HEAD
  const summary = fold.querySelector("summary");
  const coachShown = () => $("autopsy").textContent.includes("🧠 bridge insight A");
  const totalSessions = () => window.document.querySelectorAll("#stat-cards .stat-value")[2]?.textContent;
  const tab = (name) => window.document.querySelector(`.dock .tab[data-view="${name}"]`).click();

  // 1. Boot
  await waitFor(() => window.document.querySelectorAll("#today-list .card").length > 0 && window.FA.coachBrain === "claude");
  await sleep(500);
  check("boot: coach is the smarter coach", window.FA.coachBrain === "claude", `brain ${window.FA.coachBrain}`);
  check("boot: local stats and patterns render",
    window.document.querySelectorAll("#stat-cards .stat-card").length === 3
      && window.document.querySelectorAll("#autopsy .insight").length >= 1
      && $("chart-daily").innerHTML.length > 0 && $("chart-hours").innerHTML.length > 0);

  // 2. Today view: refreshes and a new session
  await refresh();
  await logSession();
  await refresh();
  check("today view: local stats follow new sessions", totalSessions() === "5", `total ${totalSessions()}`);
  check("today view: 0 autopsy requests after boot and refreshes", autopsyCount() === 0, `${autopsyCount()} request(s)`);

  // 3. You tab, fold collapsed
  tab("you");
  await sleep(400);
  check("you view open, patterns fold collapsed", $("view-you").classList.contains("active") && fold.open === false);
  let before = autopsyCount();
  await logSession();
  await refresh();
  check("you view, fold collapsed: 0 new autopsy requests", autopsyCount() - before === 0, `${autopsyCount() - before} new`);

  // 4. Expand
  before = autopsyCount();
  summary.click();
  await waitFor(() => autopsyCount() > before, 3000);
  await sleep(300);
  check("expand fold: exactly 1 new autopsy request", autopsyCount() - before === 1, `${autopsyCount() - before} new`);
  check("expand fold: coach insights shown", await waitFor(coachShown, 3000));

  // 5. Refresh with the fold open, data unchanged (cache)
  before = autopsyCount();
  await refresh();
  check("refresh with fold open: 0 new autopsy requests (cache)", autopsyCount() - before === 0, `${autopsyCount() - before} new`);
  check("refresh with fold open: coach insights still shown", await waitFor(coachShown, 3000));

  // 6. Leave the tab with the fold open, new data
  tab("list");
  await sleep(400);
  before = autopsyCount();
  await logSession();
  await refresh();
  check("today view, fold left open: 0 new autopsy requests", autopsyCount() - before === 0 && fold.open === true, `${autopsyCount() - before} new, open ${fold.open}`);
  check("today view, fold left open: local stats still update", totalSessions() === "7", `total ${totalSessions()}`);

  // 7. Come back to the You tab with the fold open
  before = autopsyCount();
  tab("you");
  await waitFor(() => autopsyCount() > before, 3000);
  await sleep(300);
  check("back on you view with fold open: exactly 1 new autopsy request", autopsyCount() - before === 1, `${autopsyCount() - before} new`);
  check("back on you view: coach insights shown", await waitFor(coachShown, 3000));

  // 8. Collapse, new data
  before = autopsyCount();
  summary.click();
  await sleep(300);
  await logSession();
  await refresh();
  check("fold collapsed again: 0 new autopsy requests", autopsyCount() - before === 0 && fold.open === false, `${autopsyCount() - before} new, open ${fold.open}`);

  // 9. Totals
  check("total paid autopsy requests: 2", autopsyCount() === 2, `${autopsyCount()} request(s)`);

  // 10. Out of order: an older request answering last must not win
  tab("you");
  await sleep(300);
  if (!fold.open) summary.click();
  await sleep(300);
  const n = store.sessions.length;
  ctx.autopsyPlan.set(n + 1, { delayMs: 2500, line: "stale insight OLD" });
  ctx.autopsyPlan.set(n + 2, { delayMs: 0, line: "fresh insight NEW" });
  ctx.autopsyAnswered.length = 0;
  await logSession();
  await refresh();
  await logSession();
  await refresh();
  await waitFor(() => ctx.autopsyAnswered.includes(n + 1) && ctx.autopsyAnswered.includes(n + 2), 5000);
  await sleep(200);
  check("out-of-order: both overlapping requests answered, older one last",
    ctx.autopsyAnswered.includes(n + 1) && ctx.autopsyAnswered.includes(n + 2) && ctx.autopsyAnswered.indexOf(n + 2) < ctx.autopsyAnswered.indexOf(n + 1),
    `answered ${ctx.autopsyAnswered.join(",")}`);
  check("out-of-order: newest coach insights stay shown",
    $("autopsy").textContent.includes("🧠 fresh insight NEW") && !$("autopsy").textContent.includes("stale insight OLD"),
    $("autopsy").textContent.slice(0, 120));
  check("no uncaught errors", errors.length === 0, errors.join(" | ").slice(0, 300));

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("✗"));
  console.log(failed.length ? `\n${failed.length} FAILED` : "\nPASS autopsy gate");
  window.close();
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
