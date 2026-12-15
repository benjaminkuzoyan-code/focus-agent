/**
 * scripts/test-voice-gate.js - Prove the student's writing voice never leaves
 * the panel unless this is the developer checkout AND the coach server has
 * granted the dev role right now.
 *
 * Why this exists: lib/voice.js rebuild() uploads up to 8 samples through the
 * coach method voiceProfile, and the server accepts that from student codes
 * (and then strips the voice from every student prompt, so it helps nobody).
 * An outside review (Codex) also reproduced a leak: on the friends build a
 * stale stored `mode: "answer"` survives boot, so chat() attaches voice
 * excerpts to every message. autoLearnVoice also reads finished Google Docs
 * into samples for anyone.
 *
 * Each scenario boots the REAL panel (working tree) in a fresh jsdom with a
 * fake coach server, drives general chat, work chat and "done", and captures
 * every outbound request. A seeded canary token in the stored samples must
 * never appear in any request body in a gated state.
 *
 * A second Codex finding: the panel gate checked the panel's CACHED settings
 * while bridgeCall reloaded the destination from storage. So when another panel
 * (or a slow save in this one) switched the server + code to a student code,
 * voice could still go to the new destination until the next health probe. The
 * old dev→student scenario waits for that probe, so it never saw the window.
 * The external, slow save and sink scenarios send inside the window and also
 * check the sink on its own (a forced-open gate must still not send voice to a
 * server+code the dev answer was not granted for).
 *
 * Also proves the voice fold holds no stored sample text in its DOM (even
 * hidden) unless voice is allowed, and that its copy admits samples are sent
 * to the coach server.
 *
 * Run: node scripts/test-voice-gate.js   (part of npm test)
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(ROOT, "sidepanel/panel.html"), "utf8");
const BRIDGE = "https://coach.example.test";
const BRIDGE2 = "https://other-coach.example.test";
const CANARY = "VOICECANARY_7f3a91";
const DOC_URL = "https://docs.google.com/document/d/voice-canary/edit";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 8000, step = 25) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await fn()) return true; } catch { /* keep polling */ }
    await sleep(step);
  }
  return false;
}

/** Two 80+ word samples; the canary sits in the first 700 chars so excerpts carry it. */
function seedSamples() {
  const body = (n) => Array.from({ length: 110 }, (_, i) => `w${n}x${i}`).join(" ");
  return [1, 2].map((n) => ({ id: "seed" + n, title: "Seed essay " + n, text: `${CANARY} sample ${n}. ${body(n)}`, words: 113, source: "paste", addedAt: 1000 + n }));
}
const SEED_PROFILE = { profile: `Writes like ${CANARY}.`, traits: ["seed trait"], avoid: [], builtAt: 1, sampleIds: ["seed1", "seed2"], fromClaude: false };

const SCEN = {
  friends: { friends: true, code: "dev-code", devMode: true },
  student: { code: "student-code", devMode: true },
  "no-role": { code: "old-code", devMode: true },
  offline: { code: "student-code", devMode: true, offline: true },
  "dev→student": { code: "dev-code", devMode: true },
  external: { code: "dev-code", devMode: true },
  "slow save": { code: "dev-code", devMode: true },
  sink: { code: "dev-code", devMode: true },
  dev: { code: "dev-code", devMode: false },
};

let current = null; // the scenario context that unhandled rejections belong to
process.on("unhandledRejection", (reason) => current?.errors.push("unhandledRejection: " + (reason?.stack || reason)));

/** Boot the real panel for one scenario. */
async function openPanel(name) {
  const cfg = SCEN[name];
  const ctx = {
    name, cfg, store: {}, errors: [], coach: [], calls: [], readDocs: [],
    healthDelay: {}, healthAnswers: [], settingsWriteDelayMs: 0, pendingSettingsWrites: 0,
  };
  current = ctx;
  const changeListeners = [];
  const store = ctx.store;
  const emit = (changes) => changeListeners.forEach((fn) => { try { fn(changes, "local"); } catch (e) { ctx.errors.push("onChanged: " + e.stack); } });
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
          if (ctx.settingsWriteDelayMs > 0 && Object.hasOwn(obj, "settings")) {
            // A Chrome write other readers already see while the writer's await has not returned yet.
            ctx.pendingSettingsWrites++;
            await sleep(ctx.settingsWriteDelayMs);
            ctx.pendingSettingsWrites--;
          }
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

  ctx.chrome = chrome;
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => ctx.errors.push("jsdomError: " + (e.detail?.stack || e.message)));
  vc.on("error", (...a) => ctx.errors.push("console.error: " + a.join(" ")));
  vc.on("warn", () => {});
  vc.on("log", () => {});

  const json = (body) => ({ ok: true, status: 200, headers: { get: () => "application/json" }, async json() { return body; }, async text() { return JSON.stringify(body); } });
  const COACH_REPLIES = {
    chat: { reply: "ok" },
    voiceProfile: { profile: "Writes like a test.", traits: ["t"], avoid: [] },
    writeStep: { text: "x" },
    answerAll: { text: "x" },
    editDoc: { ops: [], summary: "" },
  };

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
        const token = (opts.headers || {})["X-FA-Token"];
        ctx.calls.push({ url: u, body, token });
        if (u.endsWith("/build.json")) {
          if (cfg.friends) return json({ build: "friends" });
          throw new Error("no build.json on the developer checkout");
        }
        if (u.endsWith("/health")) {
          if (cfg.offline) throw new Error("offline");
          if (ctx.healthDelay[token]) await sleep(ctx.healthDelay[token]);
          ctx.healthAnswers.push({ url: u, token, at: Date.now() });
          if (token === "dev-code") return json({ ok: true, auth: true, who: "ben", role: "dev", hosted: true });
          if (token === "student-code") return json({ ok: true, auth: true, who: "amy", role: "student", hosted: true });
          if (token === "old-code") return json({ ok: true, auth: true, who: "old", hosted: true });
          return json({ ok: true, auth: true });
        }
        if (u.endsWith("/coach") && opts.method === "POST") {
          const { method, payload } = JSON.parse(body);
          ctx.coach.push({ method, payload, raw: body, url: u, token, at: Date.now(), pending: ctx.pendingSettingsWrites > 0 });
          if (cfg.offline) throw new Error("offline");
          if (method in COACH_REPLIES) return json({ ok: true, result: COACH_REPLIES[method] });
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
  window.addEventListener("unhandledrejection", (e) => ctx.errors.push("unhandledrejection: " + (e.reason?.stack || e.reason)));

  // Seed storage before any panel code runs.
  const seed = new JSDOM("", { runScripts: "outside-only" }).window;
  seed.eval(fs.readFileSync(path.join(ROOT, "adapters/schema.js"), "utf8"));
  seed.eval(fs.readFileSync(path.join(ROOT, "scripts/fixtures/mock-assignments.js"), "utf8"));
  store.assignmentsCache = { items: await seed.FA.adapters.mock.fetchAssignments(), fetchedAt: Date.now(), source: "blackbaud" };
  store.settings = { bridgeUrl: BRIDGE, bridgeToken: cfg.code, mode: "answer", voiceAuto: true, devMode: cfg.devMode };
  store.voiceSamples = seedSamples();
  store.voiceProfile = JSON.parse(JSON.stringify(SEED_PROFILE));
  ctx.seedSamplesJson = JSON.stringify(store.voiceSamples);
  ctx.seedProfileJson = JSON.stringify(store.voiceProfile);

  const srcs = [...window.document.querySelectorAll("script[src]")].map((s) => s.getAttribute("src"));
  for (const src of srcs) {
    const file = path.join(ROOT, "sidepanel", src);
    assert.ok(fs.existsSync(file), `panel.html references ${src} but it is missing`);
    try { window.eval(fs.readFileSync(file, "utf8")); } catch (e) { ctx.errors.push(`while loading ${src}: ${e.stack}`); }
  }
  // Reading the open doc for chat is a normal tutor feature, so this text has NO canary.
  window.FA.google.readDoc = async (idOrUrl) => {
    ctx.readDocs.push({ id: idOrUrl, stack: new Error().stack });
    return { id: "stub", title: "Stub doc", text: Array.from({ length: 320 }, (_, i) => `doc${i}`).join(" ") };
  };
  return ctx;
}

const chatReqs = (ctx) => ctx.coach.filter((r) => r.method === "chat");
const generalChat = (ctx) => chatReqs(ctx).filter((r) => r.payload.focus == null);
const workChat = (ctx) => chatReqs(ctx).filter((r) => r.payload.focus != null);

async function boot(ctx) {
  const claude = !ctx.cfg.offline;
  await waitFor(() => ctx.window.document.querySelectorAll("#today-list .card").length > 0 && (!claude || ctx.window.FA.coachBrain === "claude"));
}

async function sayGeneral(ctx) {
  const { $ } = ctx;
  const before = generalChat(ctx).length;
  $("chat-input").value = "hello coach, how do I get going?";
  $("chat-send").click();
  if (ctx.cfg.offline) await sleep(500);
  else await waitFor(() => generalChat(ctx).length > before);
}

/** work chat → finish. Returns { id, type }. */
async function workAndFinish(ctx) {
  const { $, window } = ctx;
  window.document.querySelector("#today-list .card .start").click();
  await waitFor(() => $("view-work").classList.contains("active") && ctx.store.activeSession);
  $("work-input").value = "what should I do first?";
  $("work-send").click();
  if (ctx.cfg.offline) await sleep(500);
  else await waitFor(() => workChat(ctx).length > 0);

  const id = ctx.store.activeSession?.assignmentId;
  const item = (ctx.store.assignmentsCache.items || []).find((a) => a.id === id);
  assert.ok(item && ["essay", "project", "other", "homework"].includes(item.type), `fixture drift: first card must be essay/project/other/homework, got ${item?.type}`);
  await window.FA.store.patchAssignmentMeta(id, { docUrl: DOC_URL });

  ctx.readDocs.length = 0;
  $("work-done").click();
  await waitFor(() => $("view-done").classList.contains("active"));
  await sleep(1300); // scheduleVoiceRebuild debounces 800 ms
  return { id, type: item.type };
}

/**
 * Call the coach client's writing methods directly (the dev chips reach these;
 * a stale or hostile panel could too). Returns the voiceProfile result.
 */
async function directCalls(ctx) {
  const { window } = ctx;
  window.__a = ctx.store.assignmentsCache.items[0];
  window.__samples = seedSamples();
  return window.eval(`(async () => {
    const step = { text: "intro paragraph", deliverable: "one paragraph", estMin: 5 };
    await FA.coach.writeStep(__a, step, [], "");
    await FA.coach.answerAll(__a, "");
    await FA.coach.editDoc(__a, [], "tighten it");
    return FA.coach.voiceProfile(__samples, "");
  })()`);
}

/** Requests that reached one server + code (the coach log and the all-calls log). */
const sentTo = (ctx, url, token) => ctx.coach.filter((r) => r.url.startsWith(url + "/") && r.token === token);
const callsTo = (ctx, url, token) => ctx.calls.filter((c) => c.url.startsWith(url + "/") && c.token === token);
const clearLogs = (ctx) => { ctx.coach.length = 0; ctx.calls.length = 0; ctx.healthAnswers.length = 0; };
const FOUR = ["chat", "writeStep", "answerAll", "editDoc"];
const hasAllFour = (reqs) => FOUR.every((m) => reqs.some((r) => r.method === m));

/** True when the voice fold's DOM holds no stored sample chips, profile text or canary (hidden DOM still counts). */
function foldHoldsNoVoice(ctx) {
  const fold = ctx.$("voice-fold");
  const list = ctx.$("voice-list");
  return Boolean(fold) && Boolean(list) && list.children.length === 0 && !fold.outerHTML.includes(CANARY);
}

const VOICE_IDS = ["voice-fold", "voice-list", "voice-paste", "voice-file", "voice-doc", "voice-import-guide", "voice-auto-toggle", "voice-rebuild"];
const foldHidden = (ctx) => { const f = ctx.$("voice-fold"); return Boolean(f) && f.hidden === true; };

/** Click every voice button a person could reach and prove nothing was collected or uploaded. */
async function pokeVoiceButtons(ctx) {
  const { $, window } = ctx;
  const words = Array.from({ length: 100 }, (_, i) => `poke${i}`).join(" ");
  $("voice-paste").click();
  await sleep(50);
  $("voice-textarea").value = words;
  $("voice-paste").click();
  $("voice-rebuild").click();
  await sleep(1300);
  check(`${ctx.name}: voice buttons collect nothing`,
    JSON.stringify(ctx.store.voiceSamples) === ctx.seedSamplesJson && ctx.coach.every((r) => r.method !== "voiceProfile"),
    `${(ctx.store.voiceSamples || []).length} samples, ${ctx.coach.filter((r) => r.method === "voiceProfile").length} voiceProfile request(s)`);
}

const results = [];
const check = (name, ok, extra = "") => results.push(`${ok ? "✓" : "✗"} ${name}${extra && !ok ? " — " + extra : ""}`);

/** Checks every gated scenario shares (friends, student, no-role, offline, dev→student). */
function gatedChecks(ctx, flow) {
  const s = ctx.name;
  const claude = !ctx.cfg.offline;
  if (claude) check(`${s}: both chat paths reached the coach`, generalChat(ctx).length > 0 && workChat(ctx).length > 0, `general ${generalChat(ctx).length}, work ${workChat(ctx).length}`);
  const leaked = chatReqs(ctx).filter((r) => r.payload.voice != null);
  check(`${s}: no voice data in any chat payload`, leaked.length === 0, `${leaked.length} chat payload(s) carried voice`);
  check(`${s}: no voiceProfile request`, ctx.coach.every((r) => r.method !== "voiceProfile"), `${ctx.coach.filter((r) => r.method === "voiceProfile").length} request(s)`);
  if (claude) {
    const withKey = ctx.coach.filter((r) => Object.hasOwn(r.payload, "voice"));
    check(`${s}: no voice key in any outbound payload`, withKey.length === 0, `${withKey.length} payload(s) (${[...new Set(withKey.map((r) => r.method))].join(", ")}) had a voice key`);
  }
  const canary = ctx.calls.filter((c) => c.body.includes(CANARY) || c.url.includes(CANARY));
  check(`${s}: canary text never left the panel`, canary.length === 0, `${canary.length} call(s) carried it`);
  check(`${s}: assignment marked done`, ctx.store.assignmentMeta?.[flow.id]?.done === true);
  const learnReads = ctx.readDocs.filter((r) => r.stack.includes("autoLearnVoice"));
  check(`${s}: finishing did not read the doc for voice`, learnReads.length === 0, `${learnReads.length} read(s)`);
  check(`${s}: stored samples untouched`, JSON.stringify(ctx.store.voiceSamples) === ctx.seedSamplesJson && JSON.stringify(ctx.store.voiceProfile) === ctx.seedProfileJson);
  check(`${s}: no uncaught errors`, ctx.errors.length === 0, ctx.errors.join(" | ").slice(0, 300));
  if (ctx.cfg.offline) check("offline: rules brain, no coach requests", ctx.window.FA.coachBrain === "rules" && ctx.coach.length === 0, `brain ${ctx.window.FA.coachBrain}, ${ctx.coach.length} request(s)`);
}

async function runGated(name) {
  const ctx = await openPanel(name);
  await boot(ctx);
  await sayGeneral(ctx);
  const flow = await workAndFinish(ctx);
  if (name === "student") {
    const before = ctx.coach.length;
    const profile = await directCalls(ctx);
    const direct = ctx.coach.slice(before);
    const methods = new Set(direct.map((r) => r.method));
    check("student: direct writeStep/answerAll/editDoc carry no voice key",
      ["writeStep", "answerAll", "editDoc"].every((m) => methods.has(m)) && direct.every((r) => !Object.hasOwn(r.payload, "voice")),
      `reached ${[...methods].join(",") || "nothing"}; voice keys on ${direct.filter((r) => Object.hasOwn(r.payload, "voice")).map((r) => r.method).join(",") || "none"}`);
    check("student: direct voiceProfile call never reaches the coach", profile === null && ctx.coach.every((r) => r.method !== "voiceProfile"), `result ${JSON.stringify(profile)}`);
  }
  gatedChecks(ctx, flow);
  if (name === "friends") {
    check("friends: stale answer mode reset to tutor", ctx.store.settings?.mode === "tutor", `mode ${ctx.store.settings?.mode}`);
    const modes = chatReqs(ctx).map((r) => r.payload.mode);
    check("friends: chat payloads say mode tutor", modes.length > 0 && modes.every((m) => m === "tutor"), `modes ${modes.join(",")}`);
    const left = VOICE_IDS.filter((id) => ctx.$(id));
    check("friends: no voice control survives", left.length === 0, left.join(", "));
  } else {
    check(`${name}: voice fold hidden`, foldHidden(ctx), ctx.$("voice-fold") ? "fold visible" : "no #voice-fold element");
    check(`${name}: voice fold holds no stored voice`, foldHoldsNoVoice(ctx), `${ctx.$("voice-list")?.children.length} chip(s), canary ${ctx.$("voice-fold")?.outerHTML.includes(CANARY)}`);
    if (name === "student") await pokeVoiceButtons(ctx);
  }
  ctx.window.close();
}

async function runDevToStudent() {
  const ctx = await openPanel("dev→student");
  await boot(ctx);
  await sayGeneral(ctx);
  const first = generalChat(ctx)[0];
  check("dev→student: before the switch, chat carried voice", Boolean(first?.payload.voice) && JSON.stringify(first.payload.voice).includes(CANARY));
  const token = ctx.$("bridge-token");
  token.value = "student-code";
  token.dispatchEvent(new ctx.window.Event("change", { bubbles: true }));
  await waitFor(() => ctx.window.FA.bridgeHealth?.role === "student");
  ctx.coach.length = 0;
  ctx.calls.length = 0;
  await sayGeneral(ctx);
  const flow = await workAndFinish(ctx);
  gatedChecks(ctx, flow);
  check("dev→student: voice fold hidden after the switch", foldHidden(ctx), ctx.$("voice-fold") ? "fold visible" : "no #voice-fold element");
  check("dev→student: voice fold holds no stored voice after the switch", foldHoldsNoVoice(ctx));
  ctx.window.close();
}

/** Another panel switches server + code; this panel must close the gate before its next request. */
async function runExternalSwitch() {
  const ctx = await openPanel("external");
  await boot(ctx);
  await sayGeneral(ctx);
  const first = generalChat(ctx)[0];
  check("external: before the switch, chat carried voice", Boolean(first?.payload.voice) && JSON.stringify(first.payload.voice).includes(CANARY));
  ctx.healthDelay["student-code"] = 2500; // keeps the new server's health answer out of the window
  clearLogs(ctx);
  const write = ctx.chrome.storage.local.set({ settings: { ...ctx.store.settings, bridgeUrl: BRIDGE2, bridgeToken: "student-code" } });
  check("external: voice gate closed right after the change", ctx.window.FA.voice.allowed() === false);
  await write;
  await sayGeneral(ctx);
  await directCalls(ctx);
  const sent = sentTo(ctx, BRIDGE2, "student-code");
  check("external: chat, writeStep, answerAll and editDoc reached the new server", hasAllFour(sent), `reached ${[...new Set(sent.map((r) => r.method))].join(",") || "nothing"}`);
  const answers = ctx.healthAnswers.filter((a) => a.url.startsWith(BRIDGE2) && a.token === "student-code");
  const firstAnswer = answers.length ? answers[0].at : Infinity;
  check("external: sends happened before the new server's health answer", sent.every((r) => r.at < firstAnswer));
  const withKey = sent.filter((r) => Object.hasOwn(r.payload, "voice"));
  check("external: no voice key reached the new server", withKey.length === 0, `${withKey.length} payload(s) (${[...new Set(withKey.map((r) => r.method))].join(", ")}) had a voice key`);
  check("external: no voiceProfile reached the new server", sent.every((r) => r.method !== "voiceProfile"));
  const canary = callsTo(ctx, BRIDGE2, "student-code").filter((c) => c.body.includes(CANARY));
  check("external: canary never reached the new server", canary.length === 0, `${canary.length} call(s)`);
  const rechecked = await waitFor(() => {
    const h = ctx.window.FA.bridgeHealth;
    return h?.role === "student" && h.sig === ctx.window.FA.bridgeSig(BRIDGE2, "student-code");
  }, 5000);
  check("external: role re-checked for the new server", rechecked, JSON.stringify(ctx.window.FA.bridgeHealth));
  check("external: voice fold holds no stored voice after the switch", foldHoldsNoVoice(ctx));
  check("external: no uncaught errors", ctx.errors.length === 0, ctx.errors.join(" | ").slice(0, 300));
  ctx.window.close();
}

/** Same panel, slow save of a new access code: the write is visible to bridgeCall before the save's await returns. */
async function runSlowSave() {
  const ctx = await openPanel("slow save");
  await boot(ctx);
  await sayGeneral(ctx);
  const first = generalChat(ctx)[0];
  check("slow save: before the switch, chat carried voice", Boolean(first?.payload.voice) && JSON.stringify(first.payload.voice).includes(CANARY));
  ctx.settingsWriteDelayMs = 2500;
  clearLogs(ctx);
  const token = ctx.$("bridge-token");
  token.value = "student-code";
  token.dispatchEvent(new ctx.window.Event("change", { bubbles: true }));
  check("slow save: voice gate closed the moment the save starts", ctx.window.FA.voice.allowed() === false);
  await waitFor(() => ctx.store.settings?.bridgeToken === "student-code");
  await sayGeneral(ctx);
  await directCalls(ctx);
  ctx.settingsWriteDelayMs = 0;
  const sent = sentTo(ctx, BRIDGE, "student-code");
  check("slow save: chat, writeStep, answerAll and editDoc reached the new code while the save was pending",
    hasAllFour(sent) && sent.every((r) => r.pending), `reached ${[...new Set(sent.map((r) => r.method))].join(",") || "nothing"}; ${sent.filter((r) => !r.pending).length} after the save finished`);
  const withKey = sent.filter((r) => Object.hasOwn(r.payload, "voice"));
  check("slow save: no voice key reached the new code", withKey.length === 0, `${withKey.length} payload(s) (${[...new Set(withKey.map((r) => r.method))].join(", ")}) had a voice key`);
  check("slow save: no voiceProfile reached the new code", sent.every((r) => r.method !== "voiceProfile"));
  const canary = callsTo(ctx, BRIDGE, "student-code").filter((c) => c.body.includes(CANARY));
  check("slow save: canary never reached the new code", canary.length === 0, `${canary.length} call(s)`);
  await waitFor(() => ctx.window.FA.bridgeHealth?.role === "student", 6000);
  check("slow save: no uncaught errors", ctx.errors.length === 0, ctx.errors.join(" | ").slice(0, 300));
  ctx.window.close();
}

/** The sink on its own: bridgeCall must not send voice to a server + code the dev answer was not bound to, even if the panel gate is stale-open. */
async function runSinkBinding() {
  const ctx = await openPanel("sink");
  await boot(ctx);
  ctx.window.FA.voice.setGate(() => true); // stands in for a stale panel
  clearLogs(ctx);
  await directCalls(ctx);
  const ws = ctx.coach.find((r) => r.method === "writeStep");
  check("sink: matching config still carries voice", Boolean(ws?.payload.voice) && JSON.stringify(ws.payload.voice.excerpts).includes(CANARY));
  clearLogs(ctx);
  ctx.store.settings = { ...ctx.store.settings, bridgeUrl: BRIDGE2, bridgeToken: "student-code" }; // no onChanged event
  const profile = await directCalls(ctx);
  const sent = sentTo(ctx, BRIDGE2, "student-code");
  const withKey = sent.filter((r) => Object.hasOwn(r.payload, "voice"));
  const reached = ["writeStep", "answerAll", "editDoc"].every((m) => sent.some((r) => r.method === m)); // not vacuous: the requests did go out
  check("sink: no voice key reached a config the dev answer was not bound to", reached && withKey.length === 0,
    `${withKey.length} payload(s) (${[...new Set(withKey.map((r) => r.method))].join(", ")}) had a voice key; ${sent.length} request(s) reached the new config`);
  check("sink: voiceProfile refused for that config", profile === null && sent.every((r) => r.method !== "voiceProfile"), `result ${JSON.stringify(profile)}`);
  check("sink: no uncaught errors", ctx.errors.length === 0, ctx.errors.join(" | ").slice(0, 300));
  ctx.window.close();
}

async function runDev() {
  const ctx = await openPanel("dev");
  await boot(ctx);
  await sayGeneral(ctx);
  const flow = await workAndFinish(ctx);
  const withCanary = (r) => Boolean(r?.payload.voice) && JSON.stringify(r.payload.voice.excerpts).includes(CANARY);
  check("dev: general chat carries voice (answer mode)", withCanary(generalChat(ctx)[0]));
  check("dev: work chat carries voice (answer mode)", withCanary(workChat(ctx)[0]));
  const reads = ctx.readDocs.filter((r) => r.stack.includes("autoLearnVoice"));
  check("dev: finishing read the doc and added an auto sample", reads.length >= 1 && (ctx.store.voiceSamples || []).some((x) => x.source === "auto"), `${reads.length} read(s)`);
  check("dev: voiceProfile rebuilt on the coach", ctx.coach.some((r) => r.method === "voiceProfile"));
  const kept = JSON.parse(ctx.seedSamplesJson).every((s) => (ctx.store.voiceSamples || []).some((x) => x.id === s.id));
  check("dev: seeded samples kept", kept && flow.id != null);
  const before = ctx.coach.length;
  await directCalls(ctx);
  const ws = ctx.coach.slice(before).find((r) => r.method === "writeStep");
  check("dev: direct writeStep carries voice", withCanary(ws));
  check("dev: voice list shows the stored samples", ctx.window.document.querySelectorAll("#voice-list .file-chip").length >= 2);
  const foldText = ctx.$("voice-fold")?.textContent || "";
  check("dev: voice fold says samples go to the coach server", foldText.includes("sent to your coach server") && !foldText.includes("Stays on this device"));
  check("dev: voice fold visible", Boolean(ctx.$("voice-fold")) && ctx.$("voice-fold").hidden === false, ctx.$("voice-fold") ? "fold hidden" : "no #voice-fold element");
  check("dev: no uncaught errors", ctx.errors.length === 0, ctx.errors.join(" | ").slice(0, 300));
  ctx.window.close();
}

(async () => {
  await runGated("friends");
  await runGated("student");
  await runGated("no-role");
  await runGated("offline");
  await runDevToStudent();
  await runExternalSwitch();
  await runSlowSave();
  await runSinkBinding();
  await runDev();

  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("✗"));
  console.log(failed.length ? `\n${failed.length} FAILED` : "\nPASS voice gate");
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
