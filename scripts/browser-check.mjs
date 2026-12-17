/**
 * scripts/browser-check.mjs - Runs the real extension in a real Chrome against a
 * fake school portal, fake Google and fake coach, so nobody has to sign in or
 * click through it by hand. Covers what the plain-node tests can't: Chrome's own
 * permission prompt, the service worker, pdf.js, and a hidden panel.
 *
 *   npm run check:browser            (about a minute; no window opens)
 *   CHROME_FOR_TESTING=/path/to/binary npm run check:browser
 *
 * Every hostname is pointed at a local server, so nothing reaches the internet,
 * and all school data below is invented. Uses a throwaway profile, deleted at the
 * end. Needs Chrome for Testing (regular Chrome ignores --load-extension) and the
 * openssl command. Not part of `npm test`, which has to run without a browser.
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTAL = "lakeview.myschoolapp.com";
const COACH = "coach.example.test";
const EXPORT_HOST = "doc-00-00-docstext.googleusercontent.com";
const DOWNLOAD_HOST = "drive.usercontent.google.com";
// 127.0.0.1 is the coach address the extension tries before one is set.
const EXPECTED_HOSTS = new Set([PORTAL, COACH, EXPORT_HOST, DOWNLOAD_HOST, "docs.google.com", "drive.google.com", "127.0.0.1"]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `\n      ${String(detail).slice(0, 600)}` : ""}`);
}

async function until(what, fn, ms = 20000) {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    const value = await fn();
    if (value) return value;
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/* ------------------------------------------------------------------ *
 * Invented school data
 * ------------------------------------------------------------------ */
const STUDENT = { first: "Jordan", last: "Testwell", email: "jordan.testwell@lakeview.example.test" };
const ID = {
  doc12: "DOC12aaaaaaaaaaaaaaaaaaaaa",
  key12: "KEY12aaaaaaaaaaaaaaaaaaaaa",
  doc13: "DOC13aaaaaaaaaaaaaaaaaaaaa",
  key13: "KEY13aaaaaaaaaaaaaaaaaaaaa",
};
const COURSE = "Algebra Practice - 1";
const FILES = {
  [ID.doc12]: { title: "Assignment 12", text: "Find the domain of each function.", images: 3, pages: 3 },
  [ID.key12]: { title: "Assignment 12 Solution Set", pages: 2 },
  [ID.doc13]: { title: "Assignment 13", text: "Find the zeros of each function.", images: 2, pages: 2 },
  [ID.key13]: { title: "Assignment 13 Solution Set", pages: 1 },
};
const docLink = (id) => ({ Url: `https://docs.google.com/document/d/${id}/edit`, ShortDescription: FILES[id].title });
const pdfLink = (id) => ({ Url: `https://drive.google.com/file/d/${id}/view`, ShortDescription: FILES[id].title });
const LINKS = { 9012: [docLink(ID.doc12), pdfLink(ID.key12)], 9013: [docLink(ID.doc13), pdfLink(ID.key13)] };

function portalDate(daysFromNow) {
  const d = new Date(Date.now() + daysFromNow * 86400000);
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} 8:00 AM`;
}
const portalItem = (n, days, status) => ({
  assignment_id: 9000 + n, assignment_index_id: 8000 + n, short_description: `Assignment ${n}`, groupname: COURSE, section_id: 77,
  assignment_type: "Homework", date_assigned: portalDate(days - 4), date_due: portalDate(days), assignment_status: status, has_link: true, long_description: "",
});

/** A small PDF with drawn lines and no text layer, like a scan. */
function scanPdf(pages) {
  const kids = Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(" ");
  let body = `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[${kids}]/Count ${pages}>>endobj\n`;
  for (let i = 0; i < pages; i += 1) {
    const lines = Array.from({ length: 800 }, (_, k) => `${(k * 7) % 600} ${(k * 13) % 780} m ${(k * 11) % 600} ${(k * 17) % 780} l S`).join("\n");
    body += `${3 + i * 2} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${4 + i * 2} 0 R/Resources<<>>>>endobj\n`;
    body += `${4 + i * 2} 0 obj<</Length ${lines.length}>>stream\n${lines}\nendstream endobj\n`;
  }
  return Buffer.from(`${body}trailer<</Root 1 0 R>>\n%%EOF`);
}

/* ------------------------------------------------------------------ *
 * The fake internet: one HTTPS server answering for every hostname
 * ------------------------------------------------------------------ */
const coachCalls = []; // { method, payload }
const scannedText = (title, page) => `BYEYE ${title} page ${page}: g(t) = √(2 - t)`;

function portalReply(url) {
  const p = url.pathname.toLowerCase();
  if (p === "/api/webapp/context") return { UserInfo: { UserId: 4242, FirstName: STUDENT.first, LastName: STUDENT.last, Email: STUDENT.email } };
  if (p.startsWith("/api/datadirect/schoolyearsget")) return [{ Label: "This year", Current: true, YearStart: portalDate(-100) }];
  if (p.startsWith("/api/datadirect/assignmentcenterassignments")) return [portalItem(12, -3, 1), portalItem(13, 2, 0)];
  const detail = p.match(/^\/api\/assignment2\/read\/(\d+)/);
  if (detail) return { LinkItems: LINKS[detail[1]] || [], DownloadItems: [] };
  return p.startsWith("/api/") ? [] : null;
}

async function coachReply(req) {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const { method, payload } = JSON.parse(raw || "{}");
  coachCalls.push({ method, payload });
  if (method === "chat") return { ok: true, result: { reply: `fake coach reply ${coachCalls.length}` } };
  if (method === "readPage") {
    await sleep(300); // long enough for pages to overlap, like a real read
    return { ok: true, result: { text: scannedText(payload.page.title, payload.page.n), figures: [], blank: false } };
  }
  return { ok: false, error: "not part of this check" };
}

async function answer(req, res) {
  const host = String(req.headers.host || "").split(":")[0];
  const url = new URL(req.url, `https://${host}`);
  const send = (status, type, body, headers = {}) => {
    res.writeHead(status, { "Content-Type": type, ...headers });
    res.end(body);
  };
  const json = (value, headers) => send(200, "application/json", JSON.stringify(value), headers);
  const pdf = (id) => (FILES[id] ? send(200, "application/pdf", scanPdf(FILES[id].pages)) : send(404, "text/plain", "no"));

  if (host === COACH) {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" };
    if (req.method === "OPTIONS") return send(204, "text/plain", "", cors);
    if (url.pathname === "/health") return json({ ok: true, auth: true, who: "check", role: "student" }, cors);
    return json(await coachReply(req), cors);
  }
  if (host === PORTAL) {
    const value = portalReply(url);
    return value ? json(value) : send(200, "text/html", "<!doctype html><title>Lakeview School</title><h1>Student portal</h1>");
  }
  if (host === "docs.google.com") {
    const id = (url.pathname.match(/\/document\/d\/([\w-]+)/) || [])[1];
    const file = FILES[id];
    if (!file) return send(404, "text/plain", "no");
    // Same shape as the real thing: the export answers with a redirect to another Google host.
    if (url.pathname.endsWith("/export")) return send(307, "text/plain", "", { Location: `https://${EXPORT_HOST}/export/${id}` });
    const images = "<img alt=''>".repeat(file.images);
    return send(200, "text/html; charset=utf-8", `<title>${file.title}</title><div class="doc-content"><p>${file.text}</p><p>${images}</p></div>`);
  }
  if (host === EXPORT_HOST) return pdf(url.pathname.split("/").pop());
  if (host === "drive.google.com") return send(303, "text/plain", "", { Location: `https://${DOWNLOAD_HOST}/download?id=${url.searchParams.get("id")}` });
  if (host === DOWNLOAD_HOST) return pdf(url.searchParams.get("id"));
  return send(404, "text/plain", "not faked");
}

async function startServer(dir) {
  const key = path.join(dir, "key.pem");
  const cert = path.join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=browser-check", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    answer(req, res).catch((e) => {
      console.error("fake server:", e.message);
      res.destroy();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server;
}

/* ------------------------------------------------------------------ *
 * Chrome, driven over its DevTools socket
 * ------------------------------------------------------------------ */
function findChrome() {
  if (process.env.CHROME_FOR_TESTING) return process.env.CHROME_FOR_TESTING;
  const base = path.join(os.homedir(), ".cache", "puppeteer", "chrome");
  const inside = ["chrome-mac-arm64", "chrome-mac-x64"].map((d) => path.join(d, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"));
  const versions = fs.existsSync(base) ? fs.readdirSync(base).sort((a, b) => b.localeCompare(a, "en", { numeric: true })) : [];
  for (const version of versions) {
    for (const rel of [...inside, path.join("chrome-linux64", "chrome")]) {
      const bin = path.join(base, version, rel);
      if (fs.existsSync(bin)) return bin;
    }
  }
  throw new Error("Chrome for Testing not found; set CHROME_FOR_TESTING to its binary");
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("couldn't connect to Chrome"));
  });
  const waiting = new Map();
  const listeners = [];
  let nextId = 0;
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (!msg.id) return listeners.forEach((fn) => fn(msg));
    const call = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (msg.error) call?.reject(new Error(msg.error.message));
    else call?.resolve(msg.result);
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      nextId += 1;
      waiting.set(nextId, { resolve, reject });
      ws.send(JSON.stringify({ id: nextId, method, params, sessionId }));
    });
  return { send, onEvent: (fn) => listeners.push(fn), close: () => ws.close() };
}

/** One page or worker: run code in it, click in it, bring it to the front. */
async function openTarget(cdp, targetId) {
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  await cdp.send("Network.enable", {}, sessionId);
  return {
    targetId,
    async run(expression) {
      const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    async click(x, y) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, sessionId);
      }
    },
    reload: () => cdp.send("Page.reload", {}, sessionId),
    front: () => cdp.send("Target.activateTarget", { targetId }),
  };
}

/* ------------------------------------------------------------------ *
 * The check
 * ------------------------------------------------------------------ */
const ORIGINS = "{ origins: [...FA.coursework.GOOGLE_FILE_ORIGINS] }";
const ALLOW_BUTTON = `[...document.querySelectorAll("#chat-messages button")].find((b) => b.textContent === "Allow reading Google files")`;
const chats = () => coachCalls.filter((c) => c.method === "chat");
const scans = () => coachCalls.filter((c) => c.method === "readPage");
const scanKeys = (calls) => calls.map((c) => `${c.payload.page.title} p${c.payload.page.n}`);
const fileIn = (payload, title) => (payload.context?.courseworkFiles || []).find((f) => f.title === title);

async function panelReady(panel) {
  await until("the panel to load with the coach and both assignments", () =>
    panel.run(`typeof FA !== "undefined" && FA.coachBrain === "claude" && typeof assignments !== "undefined" && assignments.length === 2`).catch(() => false));
}

async function ask(panel, text) {
  const before = chats().length;
  await panel.run(`document.querySelector('.dock .tab[data-view="chat"]')?.click();
    document.getElementById("chat-input").value = ${JSON.stringify(text)};
    document.getElementById("chat-send").click();`);
  await until("the coach to be asked", () => chats().length > before, 40000);
  const reply = `fake coach reply ${coachCalls.indexOf(chats()[before]) + 1}`;
  await until("the reply to show", () => panel.run(`document.getElementById("chat-messages").innerText.includes(${JSON.stringify(reply)})`));
  return chats()[before].payload;
}

async function clickAllow(panel) {
  const at = await panel.run(`(() => { const b = ${ALLOW_BUTTON}; if (!b) return null; b.scrollIntoView({ block: "center" });
    const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!at) throw new Error("no Allow button to click");
  await panel.click(at.x, at.y);
}

/** Forget every file read so far and start the panel again, like a new day. */
async function startClean(panel) {
  await panel.run(`chrome.storage.local.get(null).then((all) =>
    chrome.storage.local.remove([...Object.keys(all).filter((k) => k.startsWith("fa-cw:")), "chatHistory"]))`);
  await panel.reload();
  await sleep(500);
  await panelReady(panel);
  coachCalls.length = 0;
}

/** Chrome derives an extension's id from its manifest key: 16 bytes of SHA-256, spelled with the letters a to p. */
function extensionId(manifestKey) {
  const hash = createHash("sha256").update(Buffer.from(manifestKey, "base64")).digest("hex").slice(0, 32);
  return [...hash].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
}

async function runChecks(cdp, manifest) {
  const contacted = new Set();
  cdp.onEvent((m) => {
    if (m.method !== "Network.requestWillBeSent") return;
    const url = new URL(m.params.request.url);
    if (url.protocol === "https:" || url.protocol === "http:") contacted.add(url.hostname);
  });
  const targets = async () => (await cdp.send("Target.getTargets")).targetInfos;
  const extId = extensionId(manifest.key); // Chrome's built-in extensions have workers too, so match ours exactly
  const worker = await until("the extension to start", async () =>
    (await targets()).find((t) => t.type === "service_worker" && t.url === `chrome-extension://${extId}/background.js`));
  await openTarget(cdp, worker.targetId); // attached so its requests are seen too
  const open = async (url) => openTarget(cdp, (await cdp.send("Target.createTarget", { url })).targetId);
  const portal = await open(`https://${PORTAL}/app/student`);
  await sleep(1500);
  const panel = await open(`chrome-extension://${extId}/sidepanel/panel.html`);
  await sleep(1500);
  await panel.run(`chrome.storage.local.set({ settings: { bridgeUrl: "https://${COACH}", bridgeToken: "check-code" } })`);
  await panel.reload();
  await sleep(500);
  await panelReady(panel);
  check(`extension ${manifest.version} loads and reads assignments from the portal`, true);

  console.log("\nNew student, Google files not allowed yet");
  coachCalls.length = 0;
  const first = await ask(panel, "quiz me on algebra assignment 12");
  check("the doc's text reaches the coach", fileIn(first, "Assignment 12")?.text.includes("Find the domain"), JSON.stringify(first.context?.courseworkRead));
  check("nothing is read by eye without permission", scans().length === 0);
  check("the coach is told why the key is missing", JSON.stringify(first.context?.courseworkRead).includes("needs permission"));
  check("the key for work that isn't due yet is held back", !fileIn(first, "Assignment 13 Solution Set") && JSON.stringify(first.context.courseworkRead).includes("solution set for open work"));
  await clickAllow(panel);
  await sleep(2000);
  const afterClick = await panel.run(`chrome.permissions.contains(${ORIGINS}).then((granted) => ({ granted, waiting: Boolean(${ALLOW_BUTTON}?.disabled) }))`);
  check("Allow opens Chrome's own prompt and waits for an answer", afterClick.waiting && !afterClick.granted, JSON.stringify(afterClick));

  console.log("\nStudent says yes to Chrome's prompt");
  // Chrome draws the prompt itself, so no script can press its button. Recording
  // the approval from the extensions page makes the next click on Allow a "yes".
  const settingsPage = await open("chrome://extensions/");
  await until("the extensions page", () => settingsPage.run("Boolean(chrome.developerPrivate)"));
  for (const origin of await panel.run("FA.coursework.GOOGLE_FILE_ORIGINS")) {
    await settingsPage.run(`chrome.developerPrivate.addHostPermission(${JSON.stringify(extId)}, ${JSON.stringify(origin)})`);
  }
  await panel.front();
  await startClean(panel);
  await ask(panel, "quiz me on algebra assignment 12");
  await clickAllow(panel);
  await until("access to be granted", () => panel.run(`chrome.permissions.contains(${ORIGINS})`));
  await until("the files to be read without another message", () => scans().length >= 5);
  check("reading starts right after Allow, with no extra message", chats().length === 1);
  const next = await ask(panel, "ok go");
  check("the next answer has the math", (fileIn(next, "Assignment 12")?.text || "").includes(scannedText("Assignment 12", 3)));

  console.log("\nAllowed already, and the panel is hidden behind another tab");
  await startClean(panel);
  await portal.front();
  await sleep(500);
  check("the panel really is hidden", (await panel.run("document.visibilityState")) === "hidden");
  const started = Date.now();
  const hidden = await ask(panel, "quiz me on algebra assignment 12");
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const sheet = fileIn(hidden, "Assignment 12")?.text || "";
  const key = fileIn(hidden, "Assignment 12 Solution Set")?.text || "";
  check(`the FIRST answer has the math from all 3 pages (${seconds}s)`, [1, 2, 3].every((n) => sheet.includes(scannedText("Assignment 12", n))), sheet);
  check("the answer key is there too, with the misread warning on top", key.startsWith("[note: this answer key was read by eye") && key.includes(scannedText("Assignment 12 Solution Set", 2)), key);
  await until("the other assignment to finish in the background", () => scanKeys(scans()).filter((k) => k.startsWith("Assignment 13 p")).length === 2);
  check("the other assignment is read in the background", true);
  const keys = scanKeys(scans());
  check("no page is read twice, and the held-back key is never opened", keys.length === 7 && new Set(keys).size === 7 && !keys.some((k) => k.includes("13 Solution")), keys.join(", "));
  const sent = JSON.stringify(coachCalls);
  const leaks = [STUDENT.last, STUDENT.email, "docs.google.com", "drive.google.com", ...Object.values(ID)].filter((s) => sent.includes(s));
  check("no name, email, file link or file id is sent to the coach", leaks.length === 0, leaks.join(", "));

  const unexpected = [...contacted].filter((h) => !EXPECTED_HOSTS.has(h));
  check("the extension only contacted the portal, Google files and the coach", unexpected.length === 0, unexpected.join(", "));
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fa-browser-check-"));
  let server;
  let chrome;
  let cdp;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
    server = await startServer(dir);
    const profile = path.join(dir, "profile");
    chrome = spawn(findChrome(), [
      "--headless=new", `--user-data-dir=${profile}`, "--remote-debugging-port=0", `--load-extension=${ROOT}`, `--disable-extensions-except=${ROOT}`,
      `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`, "--ignore-certificate-errors",
      "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--window-size=900,900", "about:blank",
    ], { stdio: "ignore" });
    const portFile = path.join(profile, "DevToolsActivePort");
    await until("Chrome to start", () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").includes("\n"));
    const [port, wsPath] = fs.readFileSync(portFile, "utf8").trim().split("\n");
    cdp = await connect(`ws://127.0.0.1:${port}${wsPath}`);
    await runChecks(cdp, manifest);
  } catch (e) {
    check("the check ran to the end", false, e.stack);
  } finally {
    cdp?.close();
    if (chrome && chrome.exitCode === null) {
      const gone = new Promise((resolve) => chrome.once("exit", resolve));
      chrome.kill();
      await Promise.race([gone, sleep(5000)]);
      if (chrome.exitCode === null) chrome.kill("SIGKILL");
    }
    server?.closeAllConnections();
    server?.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
}

main();
