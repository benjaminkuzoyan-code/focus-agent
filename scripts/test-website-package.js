/**
 * scripts/test-website-package.js - The website's two ways in: the sidebar's
 * one "Open website" button (markup, openWebsite() in a vm with a fake
 * chrome, the wiring line) and the friends ZIP (package-store.sh copies and
 * checks website/, and a real build into a temp dir contains it).
 * Never touches dist/: the build writes to FA_DIST_DIR.
 * Run: node scripts/test-website-package.js
 */
const fs = require("fs");
const os = require("os");
const vm = require("vm");
const path = require("path");
const { spawnSync } = require("child_process");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const results = [];
const check = (name, ok, detail = "") => {
  results.push([name, !!ok]);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : "  -- " + detail}`);
};
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .catch((e) => check(name, false, e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : String(e)));
}

/** Slice a top-level function by its opening line; it ends at the first "\n}\n". */
function fn(source, start) {
  const a = source.indexOf(start);
  if (a < 0) throw new Error("marker not found: " + start);
  const b = source.indexOf("\n}\n", a);
  return source.slice(a, b + 3);
}

(async () => {
  await test("sidebar button markup", () => {
    const doc = new JSDOM(read("sidepanel/panel.html")).window.document;
    const all = doc.querySelectorAll("#website-btn");
    const btn = all[0];
    check("exactly one #website-btn", all.length === 1, String(all.length));
    check("it sits in header .header-right", btn && btn.parentElement && btn.parentElement.matches("header .header-right"));
    check("it is a chip chip-btn button", btn && btn.tagName === "BUTTON" && btn.className === "chip chip-btn");
    check("title and aria-label say Open website", btn && btn.getAttribute("title") === "Open website" && btn.getAttribute("aria-label") === "Open website");
    const more = doc.querySelector("#more-btn");
    check("it comes right before the settings button", btn && more && btn.nextElementSibling === more);
  });

  await test("openWebsite()", async () => {
    // The in-flight flag sits right above the function (review 8).
    const src = fn(read("sidepanel/panel.js"), "let websiteOpening = false;");
    const page = "chrome-extension://abc/website/index.html";
    function run(tabs, { twice = false } = {}) {
      const calls = { create: [], update: [], focus: [], query: [] };
      const chrome = {
        runtime: { getURL: (p) => "chrome-extension://abc/" + p },
        tabs: {
          // A slow query, like a busy browser, so a second click lands mid-flight.
          query: async (q) => { calls.query.push(q); await new Promise((r) => setTimeout(r, 20)); return tabs; },
          create: async (o) => { calls.create.push(o); return { id: 9, ...o }; },
          update: async (id, o) => { calls.update.push([id, o]); return { id }; },
        },
        windows: { update: async (id, o) => { calls.focus.push([id, o]); return { id }; } },
      };
      const ctx = vm.createContext({ chrome, setTimeout });
      vm.runInContext(src + "\nthis.openWebsite = openWebsite;", ctx);
      if (twice) return Promise.all([ctx.openWebsite(), ctx.openWebsite(), ctx.openWebsite()]).then(() => calls);
      return ctx.openWebsite().then(() => calls);
    }
    const fresh = await run([{ id: 1, windowId: 3, url: "https://portal.example.test/" }]);
    check("no open website tab: creates one", fresh.create.length === 1 && fresh.create[0].url === page && fresh.update.length === 0, JSON.stringify(fresh));
    const open = await run([{ id: 1, windowId: 3, url: "https://portal.example.test/" }, { id: 7, windowId: 4, url: page + "#study" }]);
    check("open website tab: activates it", open.update.length === 1 && open.update[0][0] === 7 && open.update[0][1].active === true, JSON.stringify(open.update));
    check("open website tab: focuses its window", open.focus.length === 1 && open.focus[0][0] === 4 && open.focus[0][1].focused === true);
    check("open website tab: no new tab", open.create.length === 0);
    const lookalike = await run([{ id: 5, windowId: 2, url: page + ".bak" }, { id: 6, windowId: 2, url: page + "?x=1" }, { id: 8, windowId: 2, url: "chrome-extension://abc/website/index.htmlx#home" }]);
    check("look-alike URLs are not the website tab: creates one", lookalike.create.length === 1 && lookalike.update.length === 0, JSON.stringify(lookalike));
    const bare = await run([{ id: 11, windowId: 6, url: page }]);
    check("the bare website URL is matched", bare.update.length === 1 && bare.update[0][0] === 11 && bare.create.length === 0);
    const rapid = await run([{ id: 1, windowId: 3, url: "https://portal.example.test/" }], { twice: true });
    check("rapid repeat clicks open one tab", rapid.create.length === 1 && rapid.query.length === 1, JSON.stringify(rapid));
    const after = await run([]);
    check("the button works again after the first open finishes", after.create.length === 1);
  });

  await test("wiring", () => {
    const panel = read("sidepanel/panel.js");
    const line = '$("website-btn").addEventListener("click", openWebsite);';
    check("panel.js wires the button with one line", panel.split(line).length === 2);
  });

  await test("package-store.sh", () => {
    const sh = read("scripts/package-store.sh");
    check("copies website/", /cp -R[\s\S]*"\$ROOT\/website"[\s\S]*"\$STAGE\/"/.test(sh));
    check("website/index.html must exist in the stage", /for must in [^;\n]*website\/index\.html/.test(sh));
    check("website is a reference-check prefix", /\(([a-z]+\|)*website(\|[a-z]+)*\)\/\[A-Za-z0-9_/.test(sh));
    check("honors FA_DIST_DIR", /FA_DIST_DIR/.test(sh));
  });

  await test("friends build", () => {
    const version = JSON.parse(read("manifest.json")).version;
    const name = `focus-agent-${version}-friends.zip`;
    const distZip = path.join(ROOT, "dist", name);
    const distBefore = fs.existsSync(distZip) ? fs.statSync(distZip).mtimeMs : null;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fa-website-pkg-"));
    try {
      const build = spawnSync("bash", [path.join(ROOT, "scripts/package-store.sh"), "--friends"], {
        cwd: ROOT,
        env: { ...process.env, FA_DIST_DIR: tmp },
        encoding: "utf8",
        timeout: 120000,
      });
      check("friends build exits 0", build.status === 0, (build.stderr || build.stdout || "").trim().split("\n").slice(-3).join(" | "));
      const zip = path.join(tmp, name);
      check("ZIP written to FA_DIST_DIR", fs.existsSync(zip), zip);
      const distAfter = fs.existsSync(distZip) ? fs.statSync(distZip).mtimeMs : null;
      check("dist/ is untouched", distAfter === distBefore);
      const list = spawnSync("unzip", ["-Z1", zip], { encoding: "utf8" });
      const entries = new Set((list.stdout || "").split("\n").map((l) => l.trim()).filter(Boolean));
      const want = ["website/index.html", "website/website.css", "website/website.js", "website/home.js", "website/study.js", "website/guide-view.js", "lib/study-guide.js"];
      const missing = want.filter((w) => !entries.has(w));
      check("ZIP contains website/ and lib/study-guide.js", list.status === 0 && missing.length === 0, missing.join(","));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
    check("temp dir removed", !fs.existsSync(tmp));
  });

  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
