/**
 * scripts/test-friends-panel.js - Boot the side panel FROM THE FRIENDS ZIP
 * (the archive people actually receive, with its real build.json) in jsdom
 * and prove the friends build survives startup, a ↻ refresh, a coach-settings
 * save and a reopen with no null dereferences.
 *
 * Why this exists: applyBuildFlag() removes every developer control at boot,
 * and loadAssignments() used to write to those controls unconditionally, so
 * the friends build crashed before the first assignment rendered while the
 * developer checkout (which keeps the controls) passed every smoke run.
 *
 * It always packages a fresh friends ZIP first (bash scripts/package-store.sh
 * --friends), so a stale archive can never be the thing that passes. The ZIP is
 * built into a temp dir (FA_DIST_DIR), so npm test never deletes or rewrites
 * the real release ZIP in dist/. A snapshot of dist/ proves it.
 *
 * Run: node scripts/test-friends-panel.js   (also the last step of npm test)
 */
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JSDOM, VirtualConsole } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const version = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8")).version;
const realDist = path.join(ROOT, "dist");

/** Names, sizes and mtimes of everything in dist/ ("absent" when the folder is missing). */
function distSnapshot() {
  if (!fs.existsSync(realDist)) return "absent";
  return fs.readdirSync(realDist).sort().map((name) => {
    const st = fs.statSync(path.join(realDist, name));
    return `${name}:${st.size}:${st.mtimeMs}`;
  }).join("|");
}
const distBefore = distSnapshot();

// Always build fresh into an empty temp dir (absolute: the packager zips from inside its stage dir).
const DIST_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "focus-friends-dist-"));
process.on("exit", () => fs.rmSync(DIST_TMP, { recursive: true, force: true }));
const archive = path.join(DIST_TMP, `focus-agent-${version}-friends.zip`);
const packOut = execFileSync("bash", ["scripts/package-store.sh", "--friends"], { cwd: ROOT, encoding: "utf8", env: { ...process.env, FA_DIST_DIR: DIST_TMP } });
assert.ok(packOut.includes(`packaged (friends): ${archive}`), `packager must report ${archive}; got: ${packOut.slice(-300)}`);
assert.ok(fs.existsSync(archive), `friends archive must exist after packaging: ${archive}`);
assert.equal(distSnapshot(), distBefore, "packaging must not touch the real dist/ folder");
const archiveSha = require("node:crypto").createHash("sha256").update(fs.readFileSync(archive)).digest("hex");

// Extract the real archive so every file under test is the shipped one.
const EXTRACT = fs.mkdtempSync(path.join(os.tmpdir(), "focus-friends-panel-"));
process.on("exit", () => fs.rmSync(EXTRACT, { recursive: true, force: true }));
execFileSync("unzip", ["-q", archive, "-d", EXTRACT]);
const buildJson = fs.readFileSync(path.join(EXTRACT, "build.json"), "utf8");
assert.equal(JSON.parse(buildJson).build, "friends", "archive build flag must say friends");
const html = fs.readFileSync(path.join(EXTRACT, "sidepanel/panel.html"), "utf8");

const DEV_CONTROLS = ["dev-toggle", "dev-mode-row", "dev-badge", "dev-fold", "mode-select", "nightly-toggle", "autopilot-toggle", "auto-done-toggle", "voice-drive", "voice-fold", "voice-paste", "voice-file", "voice-doc", "voice-import-guide", "voice-auto-toggle", "voice-rebuild"];
const STUDENT_CONTROLS = ["coach-speaks-toggle", "video-frames-toggle", "bridge-url", "bridge-token", "google-btn", "annotate-btn", "refresh-btn"];

/** One fake chrome.* + storage shared across "reopens" so saved settings survive. */
const store = {};
const changeListeners = [];
const emit = (changes) => changeListeners.forEach((fn) => { try { fn(changes, "local"); } catch (e) { bootErrors.push("onChanged: " + e.stack); } });
let bootErrors = [];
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
  runtime: { onMessage: { addListener() {}, removeListener() {} }, async sendMessage() { return {}; }, getManifest: () => ({ version }), getURL: (p) => "chrome-extension://test/" + p },
  scripting: { async insertCSS() {}, async executeScript() {} },
  identity: { getAuthToken: (o, cb) => cb && cb(undefined) },
  alarms: { create() {}, clear() {} },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// panel.js boots in an async IIFE evaluated in the jsdom window; a crash there
// surfaces as an unhandled rejection in Node, not in the window. Capture it as
// a finding so the report names the line instead of the process dying.
process.on("unhandledRejection", (reason) => bootErrors.push("unhandledRejection: " + (reason?.stack || reason)));

/** Boot one panel instance from the extracted archive; returns window + captured errors. */
async function openPanel() {
  const errors = [];
  bootErrors = errors;
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push("jsdomError: " + (e.detail?.stack || e.message)));
  vc.on("error", (...a) => errors.push("console.error: " + a.join(" ")));
  vc.on("warn", () => {});
  vc.on("log", () => {});
  const dom = new JSDOM(html, {
    url: "chrome-extension://test/sidepanel/panel.html",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.chrome = chrome;
    // jsdom has no media engine; real Chrome motion behavior is tested in test-student-navigation.
    window.matchMedia = media => ({media, matches:false, addEventListener(){}, removeEventListener(){}});
      // The ONLY fetch that succeeds is build.json, served from the archive itself.
      window.fetch = async (url) => {
        if (String(url).endsWith("/build.json")) return { ok: true, async json() { return JSON.parse(buildJson); } };
        throw new Error("offline");
      };
      window.confirm = () => false;
      window.navigator.clipboard = { writeText: async () => {} };
      let lock = Promise.resolve();
      window.navigator.locks = { request(name, work) { const next = lock.then(() => work({ name })); lock = next.catch(() => {}); return next; } };
      window.scrollTo = () => {};
    },
  });
  const { window } = dom;
  window.addEventListener("unhandledrejection", (e) => errors.push("unhandledrejection: " + (e.reason?.stack || e.reason)));
  const srcs = [...window.document.querySelectorAll("script[src]")].map((s) => s.getAttribute("src"));
  for (const src of srcs) {
    const file = path.join(EXTRACT, "sidepanel", src);
    assert.ok(fs.existsSync(file), `panel.html references ${src} but the archive lacks it`);
    try { window.eval(fs.readFileSync(file, "utf8")); } catch (e) { errors.push(`while loading ${src}: ${e.stack}`); }
  }
  await sleep(2500); // boot: health probe times out at 1.5 s, then cached assignments load
  return { window, errors };
}

(async () => {
  // Seed a cached assignment list from the repo fixture so the list has something to render.
  const seed = new JSDOM("", { runScripts: "outside-only" }).window;
  seed.eval(fs.readFileSync(path.join(EXTRACT, "adapters/schema.js"), "utf8"));
  seed.eval(fs.readFileSync(path.join(ROOT, "scripts/fixtures/mock-assignments.js"), "utf8"));
  store.assignmentsCache = { items: await seed.FA.adapters.mock.fetchAssignments(), fetchedAt: Date.now(), source: "blackbaud" };
  // Developer flags a friend could never have set must be cleared at boot.
  store.settings = { devMode: true, autopilot: true, autoDone: true, nightlyPlan: true, mode: "answer" };

  const results = [];
  const check = (name, ok, extra = "") => results.push(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
  const noErrors = (errors) => errors.length === 0;

  // 1. Startup
  let { window, errors } = await openPanel();
  let $ = (id) => window.document.getElementById(id);
  check("startup: no errors or unhandled rejections", noErrors(errors), errors.join(" | ").slice(0, 300));
  check("startup: body carries friends-build", window.document.body.classList.contains("friends-build"));
  check("startup: developer controls absent", DEV_CONTROLS.every((id) => !$(id)), DEV_CONTROLS.filter((id) => $(id)).join(", ") || "none present");
  check("startup: no .dev element survives", window.document.querySelectorAll(".dev").length === 0, `${window.document.querySelectorAll(".dev").length} left`);
  check("startup: student settings remain", STUDENT_CONTROLS.every((id) => $(id)), STUDENT_CONTROLS.filter((id) => !$(id)).join(", ") || "all present");
  check("startup: coach-speech + video rows are not inside a developer row", ["coach-speaks-toggle", "video-frames-toggle"].every((id) => $(id) && !$(id).closest(".dev")));
  check("startup: saved developer flags cleared", ["devMode", "autopilot", "autoDone", "nightlyPlan"].every((k) => store.settings[k] === false) && store.settings.mode === "tutor", JSON.stringify(store.settings));
  const cards = window.document.querySelectorAll("#today-list .card");
  check("startup: cached assignments render", cards.length > 0, `${cards.length} cards`);
  check("startup: list view active", $("view-list").classList.contains("active"));

  // 2. ↻ refresh re-runs loadAssignments() + refreshAll() against the trimmed DOM
  errors.length = 0;
  $("refresh-btn").click();
  await sleep(600);
  check("refresh: ↻ completes without errors", noErrors(errors), errors.join(" | ").slice(0, 300));
  const refreshed = window.document.querySelectorAll("#today-list .card").length;
  // Must be non-zero: an all-crashed panel has 0 === 0 and would pass a bare equality check.
  check("refresh: assignments still render", refreshed > 0 && refreshed === cards.length, `${refreshed} cards (startup ${cards.length})`);
  check("refresh: spinner cleared", !$("refresh-btn").classList.contains("spinning"));

  // 3. Save coach settings from the ⚙ view
  errors.length = 0;
  $("more-btn").click();
  await sleep(100);
  check("settings: ▸more opens", $("view-more").classList.contains("active"));
  // Drive each control only if it exists: a missing one is reported below, not thrown here.
  // One save at a time, like a person clicking: FA.store.setSettings is read-modify-write,
  // so two saves in the same tick would clobber each other (a separate, latent issue).
  const setControl = async (id, prop, value) => { const el = $(id); if (!el) return; el[prop] = value; el.dispatchEvent(new window.Event("change", { bubbles: true })); await sleep(50); };
  await setControl("coach-speaks-toggle", "checked", true);
  await setControl("video-frames-toggle", "checked", true);
  await setControl("bridge-url", "value", "https://coach.example.test");
  await sleep(2200); // bridge re-probe (offline) must settle before the window is thrown away
  check("settings: coach speaks + video frames persisted", store.settings.coachSpeaksUp === true && store.settings.videoFrames === true, JSON.stringify({ coachSpeaksUp: store.settings.coachSpeaksUp, videoFrames: store.settings.videoFrames }));
  check("settings: coach link persisted", store.settings.bridgeUrl === "https://coach.example.test");
  check("settings: saving produced no errors", noErrors(errors), errors.join(" | ").slice(0, 300));
  check("settings: developer flags still off after saves", ["devMode", "autopilot", "autoDone", "nightlyPlan"].every((k) => !store.settings[k]) && store.settings.mode === "tutor");

  // 4. Reopen the panel (new document, same storage) — the saved settings come back, still no dev controls
  window.close();
  ({ window, errors } = await openPanel());
  $ = (id) => window.document.getElementById(id);
  check("reopen: no errors", noErrors(errors), errors.join(" | ").slice(0, 300));
  check("reopen: developer controls still absent", DEV_CONTROLS.every((id) => !$(id)));
  check("reopen: coach settings restored into the controls", Boolean($("coach-speaks-toggle")?.checked && $("video-frames-toggle")?.checked) && $("bridge-url")?.value === "https://coach.example.test");
  check("reopen: assignments render", window.document.querySelectorAll("#today-list .card").length > 0);
  window.close();

  check("dist: real release folder untouched", distSnapshot() === distBefore);

  console.log(`friends panel regression — ${path.basename(archive)} sha256:${archiveSha}`);
  console.log(results.join("\n"));
  const failed = results.filter((r) => r.startsWith("✗"));
  console.log(failed.length ? `\n${failed.length} FAILED` : "\nPASS friends panel: startup, refresh, settings save and reopen on the shipped build");
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
