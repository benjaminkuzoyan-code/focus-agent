/**
 * lib/coursework.js - Reads the files attached to a class's assignments so the
 * coach chat can drill real problems. One job: decide which attached files a
 * chat question needs, read them through injected readers, and return
 * server-capped, privacy-stripped text plus a plain outcome for every file.
 *
 * This module makes no network call of its own and never touches chrome,
 * document or fetch at load time: every reader (portal links, Google Docs,
 * PDFs) is passed in by the side panel, so tests run offline.
 *
 *   FA.coursework.create(deps).forQuestion({ assignments, matchedCourses, focus, messages, onReading })
 *     -> { files, report, needsPermission }
 *
 *   files  -> context.courseworkFiles  [{ assignment, course, title, kind, truncated, text }]
 *   report -> context.courseworkRead   per-file outcomes with a plain reason
 *
 * Fail closed: a link is only read when its host is exactly docs.google.com or
 * drive.google.com and its id is well formed. Every fetch URL is rebuilt from
 * that id; a teacher's original URL is never handed to a reader.
 */
(function () {
  const FA = (globalThis.FA = globalThis.FA || {});

  // The first three mirror what the hosted server keeps (24 files, 5000 chars
  // each, 60000 total), so we never pay to read text it would drop.
  const LIMITS = Object.freeze({
    files: 24,
    perFile: 5000,
    total: 60000,
    batch: 4,        // portal listings and file reads run this many at a time
    scans: 10,       // by-eye page reads per question
    listed: 30,      // assignments whose attachments we list per question
    cacheDays: 7,
    timeoutMs: 20000,
    waitMs: 25000,   // longest an answer waits for the pages of the assignment it names
  });

  // Hosts the extension may be granted at runtime for Drive files and the
  // redirects Google serves them from (see optional_host_permissions).
  const GOOGLE_FILE_ORIGINS = Object.freeze([
    "https://drive.google.com/*",
    "https://drive.usercontent.google.com/*",
    "https://*.googleusercontent.com/*",
  ]);

  // Every reason the coach is shown comes from here. Never an error message:
  // those can carry URLs and ids.
  const REASON = Object.freeze({
    openSolution: "solution set for open work, not read",
    needsPermission: "needs permission",
    overLimit: `over the ${LIMITS.files}-file limit, not read this time`,
    overTotal: `over the ${LIMITS.total}-character total, not sent this time`,
    noText: "no text found",
    cantOpen: "couldn't open the file",
    notPdf: "not a PDF, not read",
    signIn: "Drive wants you signed in",
    timeout: "took too long; will try again next message",
    listing: "attached files couldn't be listed; open your school portal tab",
    cut: "long file; only the start was sent",
    mathPermission: "math images not read: needs permission",
    scanMath: "math is in images; reading by eye now, ready on your next message",
    scanPages: "scanned pages; reading by eye now, ready on your next message",
    morePages: "more pages to read by eye; ready on a later message",
    scanBlocked: "images not read: couldn't open the file as a PDF",
    scanStopped: "couldn't read the pages by eye this time",
    unsupported: "unsupported link, not read",
    website: "website, not read",
    video: "video, not read",
    portalFile: "portal file, not read",
    form: "Google Form, not read",
    sheet: "Google Sheet, not read",
    slides: "Google Slides, not read",
    folder: "Drive folder, not read",
  });

  const REPORT_NOTE =
    "Only the texts in courseworkFiles were read. Files marked skipped or failed were not read. " +
    "Files marked pending will be ready on the student's next message.";
  const REPORT_MAX = 60;
  const ID_PATTERN = /^[\w-]{20,}$/;

  /* ------------------------------------------------------------------ *
   * Links: which ones are readable, and why the rest are not
   * ------------------------------------------------------------------ */

  const skip = (reason) => ({ kind: "skip", reason });

  function hostIs(host, domain) {
    return host === domain || host.endsWith(`.${domain}`);
  }

  function classifyDocsHost(url) {
    const path = url.pathname;
    const doc = path.match(/^\/document\/(?:u\/\d+\/)?d\/([\w-]+)/);
    if (doc) return ID_PATTERN.test(doc[1]) ? { kind: "gdoc", id: doc[1] } : skip(REASON.unsupported);
    if (path.startsWith("/forms")) return skip(REASON.form);
    if (path.startsWith("/spreadsheets")) return skip(REASON.sheet);
    if (path.startsWith("/presentation")) return skip(REASON.slides);
    return skip(REASON.unsupported);
  }

  function classifyDriveHost(url) {
    const path = url.pathname;
    if (/^\/drive\/(?:u\/\d+\/)?folders\//.test(path)) return skip(REASON.folder);
    const file = path.match(/^\/file\/(?:u\/\d+\/)?d\/([\w-]+)/);
    const queryId = path === "/open" || path === "/uc" ? url.searchParams.get("id") : null;
    const id = file ? file[1] : queryId;
    return id && ID_PATTERN.test(id) ? { kind: "pdf", id } : skip(REASON.unsupported);
  }

  /**
   * What is this link? { kind: "gdoc" | "pdf", id } when we may read it, else
   * { kind: "skip", reason }. The hostname is matched exactly (parsed, not
   * searched for in the string), so docs.google.com.evil.test is just a website.
   */
  function classifyLink(link) {
    if (link && link.download === true) return skip(REASON.portalFile);
    let url;
    try {
      url = new URL(String((link && link.url) || ""));
    } catch {
      return skip(REASON.unsupported);
    }
    if (url.protocol !== "https:") return skip(REASON.unsupported);
    const host = url.hostname.toLowerCase();
    if (host === "docs.google.com") return classifyDocsHost(url);
    if (host === "drive.google.com") return classifyDriveHost(url);
    if (host === "youtu.be" || hostIs(host, "youtube.com")) return skip(REASON.video);
    if (hostIs(host, "myschoolapp.com") || hostIs(host, "blackbaud.com")) return skip(REASON.portalFile);
    return skip(REASON.website);
  }

  /** Solution sets are held back for open work (the tutor boundary). The hyphen variant only widens what is held back. */
  function isSolutionSet(text) {
    return /solution|answer[\s-]?key/i.test(String(text || ""));
  }

  // The reader fetches whatever URL it is given with the student's cookies,
  // so these are rebuilt from a validated id and never copied from a teacher's link.
  const docUrl = (id) => `https://docs.google.com/document/d/${id}/edit`;
  const driveUrl = (id) => `https://drive.google.com/uc?export=download&id=${id}`;

  /* ------------------------------------------------------------------ *
   * Which assignments does this question need?
   * ------------------------------------------------------------------ */

  const dueMs = (item) => Date.parse(item && item.dueDate);
  const isPastDue = (item, now) => {
    const due = dueMs(item);
    return Number.isFinite(due) && due < now; // missing or unparsable date: treat as open (fail closed)
  };

  /**
   * Assignment numbers the student named lately ("assignment 33", "hw #2").
   * The number must follow a label word or "#": a bare number is usually part
   * of an answer ("I got t <= 2"), and treating it as an assignment pulled the
   * wrong file to the front.
   */
  const NUMBER_LABEL = /(?:\b(?:assignment|homework|hw|worksheet|packet|lab|quiz|test|set)\s*#?\s*|#\s*)(\d{1,3})(?![\p{L}\p{N}])/giu;
  function numbersAsked(messages) {
    const recent = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.role === "user")
      .slice(-3)
      .map((m) => String(m.text || ""))
      .join(" ");
    return new Set([...recent.matchAll(NUMBER_LABEL)].map((m) => m[1]));
  }

  function titleHasNumber(item, numbers) {
    if (!numbers.size) return false;
    const words = String(item.title || "").toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    return words.some((w) => numbers.has(w));
  }

  /**
   * Assignments whose files we read, most relevant first. Nothing is read
   * unless a class was matched or an assignment is focused (a vague question
   * gets no files). Ordering by distance from today keeps both upcoming and
   * recent work, and interleaves several matched classes so they share the cap.
   */
  function pickAssignments(list, { matchedCourses = [], focus = null, messages = [], now = Date.now() } = {}) {
    const classes = new Set(matchedCourses);
    if (!classes.size && !focus) return [];
    const numbers = numbersAsked(messages);
    const seen = new Set();
    const keep = (item) => {
      if (!item || seen.has(item.id)) return false;
      seen.add(item.id);
      return Boolean(item.hasAttachments || (item.links && item.links.length));
    };
    const picked = [];
    if (focus && keep(focus)) picked.push(focus);
    const rest = (Array.isArray(list) ? list : []).filter((a) => a && classes.has(a.course) && keep(a));
    const distance = (a) => (Number.isFinite(dueMs(a)) ? Math.abs(dueMs(a) - now) : Infinity);
    rest.sort((a, b) => {
      const byNumber = Number(titleHasNumber(b, numbers)) - Number(titleHasNumber(a, numbers));
      return byNumber || distance(a) - distance(b);
    });
    return picked.concat(rest);
  }

  /** The one plain line shown while files are read. */
  function readingLine(matchedCourses, focus) {
    const classes = Array.isArray(matchedCourses) ? matchedCourses : [];
    if (classes.length === 1) return `Reading your ${String(classes[0]).replace(/\s+-\s*\d+\s*$/, "")} files…`;
    if (classes.length > 1) return "Reading your class files…";
    if (focus) return "Reading this assignment's files…";
    return "Reading your class files…";
  }

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  function once(fn) {
    let done = false;
    return (...args) => {
      if (done) return;
      done = true;
      try {
        fn(...args);
      } catch {
        /* a broken progress line must never stop the reading */
      }
    };
  }

  class TimeoutError extends Error {}

  function withTimeout(promise, ms) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError("timeout")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  }

  /** Error -> one of our fixed reasons. e.message can hold URLs and ids, so it is only inspected, never copied. */
  function reasonFor(err) {
    if (err instanceof TimeoutError) return REASON.timeout;
    const msg = String((err && err.message) || "").toLowerCase();
    if (/not a pdf|web page|invalid pdf|missing pdf/.test(msg)) return REASON.notPdf;
    if (/signed in/.test(msg)) return REASON.signIn;
    return REASON.cantOpen;
  }

  const looksLikeUrl = (s) => /:\/\/|www\.|\.(com|org|net|edu|gov|io)\b/i.test(s);

  /** The teacher's label, or a neutral name when it is empty or a URL (so no link text leaks). */
  function titleFor(label, word, run) {
    const clean = String(label || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (clean && !looksLikeUrl(clean)) return clean;
    run.counters[word] = (run.counters[word] || 0) + 1;
    return `${word} ${run.counters[word]}`;
  }

  /** An assignment title as the coach should see it: the portal sends HTML entities ("&amp;", "&#160;"). */
  function cleanTitle(title) {
    return decodeEntities(String(title || "")).replace(/\s+/g, " ").trim().slice(0, 180);
  }

  function rowFor(item, title, kind, outcome, reason) {
    const row = {
      assignment: cleanTitle(item.title),
      course: String(item.course || "").slice(0, 100),
      title,
      kind,
      outcome,
    };
    if (reason) row.reason = reason;
    return row;
  }

  /* ------------------------------------------------------------------ *
   * Math: MathML in image alt text is free, no scan needed
   * ------------------------------------------------------------------ */

  const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", minus: "\u2212" };
  const MATH_CAP = 400;       // characters kept per converted expression
  const MATH_SECTION_CAP = 3000;
  const MATH_HEADING = "Math from the doc's images, in reading order:";

  function codePoint(n) {
    try {
      return String.fromCodePoint(n);
    } catch {
      return "";
    }
  }

  function decodeEntities(s) {
    return s
      .replace(/&#x([0-9a-f]+);/gi, (_, h) => codePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => codePoint(parseInt(d, 10)))
      .replace(/&(amp|lt|gt|quot|apos|nbsp|minus);/g, (_, name) => NAMED_ENTITIES[name]);
  }

  /** The MathML string inside an image's alt text: the JSON form {"mathml": "..."} or a bare <math> string. */
  function mathmlSource(alt) {
    const s = String(alt == null ? "" : alt).trim();
    if (s.startsWith("{")) {
      try {
        const parsed = JSON.parse(s);
        return typeof (parsed && parsed.mathml) === "string" ? parsed.mathml : "";
      } catch {
        return "";
      }
    }
    return s.includes("<math") ? s : "";
  }

  /** Tags and text into a small tree. Forgiving on purpose: alt text is not always well formed. */
  function parseMathTree(src) {
    const root = { name: "root", kids: [] };
    const stack = [root];
    for (const m of src.matchAll(/<(\/?)([a-zA-Z][\w:-]*)[^>]*?(\/?)>|([^<]+)/g)) {
      const top = stack[stack.length - 1];
      if (m[4] !== undefined) {
        if (m[4].trim()) top.kids.push({ text: m[4] });
        continue;
      }
      const name = m[2].toLowerCase().replace(/^m:/, "");
      if (m[1]) {
        const at = stack.map((n) => n.name).lastIndexOf(name);
        if (at > 0) stack.length = at; // closes the nearest matching open tag
      } else {
        const node = { name, kids: [] };
        top.kids.push(node);
        if (!m[3]) stack.push(node);
      }
    }
    return root;
  }

  const isParenthesized = (s) => {
    if (s[0] !== "(" || s[s.length - 1] !== ")") return false;
    let depth = 0;
    for (let i = 0; i < s.length; i++) {
      depth += s[i] === "(" ? 1 : s[i] === ")" ? -1 : 0;
      if (depth === 0 && i < s.length - 1) return false;
    }
    return true;
  };
  // x^2 stays x^2, but an exponent like n+1 becomes x^(n+1).
  const grouped = (s) => (/^[\w.]*$/.test(s) || isParenthesized(s) ? s : `(${s})`);

  function renderMath(node, depth) {
    if (node.text !== undefined) return decodeEntities(node.text).replace(/\s+/g, " ").trim();
    if (depth > 40 || node.name === "annotation" || node.name === "annotation-xml") return "";
    const k = node.kids.map((kid) => renderMath(kid, depth + 1));
    switch (node.name) {
      case "msup": return `${grouped(k[0] || "")}^${grouped(k[1] || "")}`;
      case "msub": return `${grouped(k[0] || "")}_${grouped(k[1] || "")}`;
      case "msubsup": return `${grouped(k[0] || "")}_${grouped(k[1] || "")}^${grouped(k[2] || "")}`;
      case "mfrac": return `(${k[0] || ""})/(${k[1] || ""})`;
      case "msqrt": return `sqrt(${k.join("")})`;
      case "mroot": return `root(${k[1] || ""}, ${k[0] || ""})`;
      case "mfenced": return `(${k.join(",")})`;
      default: return k.join("");
    }
  }

  /**
   * Alt text -> plain text math ("x^2", "(1)/(2)", "sqrt(x+1)"), or "" when the
   * alt text holds no MathML. Teacher docs often store each equation image's
   * MathML in its alt text; reading that costs nothing, unlike a by-eye scan.
   * Prefers a TeX annotation when one is there. Never throws.
   */
  function mathmlToText(alt) {
    try {
      const src = mathmlSource(alt).slice(0, 8000);
      if (!src) return "";
      const tex = src.match(/<annotation[^>]*encoding="application\/x-tex"[^>]*>([\s\S]*?)<\/annotation>/i);
      if (tex) return decodeEntities(tex[1]).replace(/\s+/g, " ").trim().slice(0, MATH_CAP);
      return renderMath(parseMathTree(src), 0).replace(/\s+/g, " ").trim().slice(0, MATH_CAP);
    } catch {
      return "";
    }
  }

  /** The converted math of a doc's images, with each image's position, and how many images that covered. */
  function mathSection(alts) {
    const lines = [];
    alts.forEach((alt, i) => {
      const math = mathmlToText(alt);
      if (math) lines.push(`image ${i + 1}: ${math}`);
    });
    const section = lines.length ? `${MATH_HEADING}\n${lines.join("\n")}`.slice(0, MATH_SECTION_CAP) : "";
    return { section, covered: lines.length };
  }

  /* ------------------------------------------------------------------ *
   * Per-file cache entries (chrome.storage.local, one key per Google id)
   * ------------------------------------------------------------------ */

  const CACHE_PREFIX = "fa-cw:";
  const ENTRY_VERSION = 2;       // 2: garbled PDF text layers are no longer stored as text
  const BASE_TEXT_CAP = 12000;   // stored base text; what is sent is capped again at perFile
  const PAGE_TEXT_CAP = 4000;
  const WEAK_PAGE_CHARS = 150;   // a text layer shorter than this: the words aren't the point of the page
  const SCAN_RETRY_MS = 6 * 3600 * 1000; // after a failed export/download, don't hammer it every question
  const DAY_MS = 86400000;

  /**
   * Some PDFs have a text layer whose font maps to the wrong letters, so the
   * text is long but unreadable (seen live in teacher solution sets: "$VVLJQPHQW"
   * for "Assignment"). Two signs, either is enough: many characters from scripts
   * a worksheet would not mix in, or almost no lowercase letters. A file judged
   * garbled is read by eye instead, so a wrong guess costs a scan, never a wrong
   * answer. A document written in a non-Latin script is judged garbled too and
   * gets read by eye.
   */
  const GARBLED_MIN_CHARS = 200;
  function looksGarbled(text) {
    const chars = [...String(text || "").replace(/\s+/g, "")];
    if (chars.length < GARBLED_MIN_CHARS) return false;
    let strange = 0;
    let letters = 0;
    let lower = 0;
    for (const ch of chars) {
      const code = ch.codePointAt(0);
      const greek = code >= 0x370 && code <= 0x3ff;         // θ, π: normal in math
      const symbols = code >= 0x2000 && code <= 0x23ff;     // dashes, quotes, math signs, arrows
      if (code > 0x24f && !greek && !symbols) strange += 1;
      if (/[A-Za-z]/.test(ch)) letters += 1;
      if (/[a-z]/.test(ch)) lower += 1;
    }
    if (strange / chars.length > 0.15) return true;
    return letters >= 100 && lower / letters < 0.2;
  }

  const exportUrl = (id) => `https://docs.google.com/document/d/${id}/export?format=pdf`;
  const range = (n) => Array.from({ length: Math.min(Math.max(0, n), 80) }, (_, i) => i + 1);

  /** True while the entry still has pages (or, for a doc, an export) waiting for a by-eye read. */
  const needsScan = (entry) => !entry.fail && (entry.todo === null || entry.todo.length > 0);
  const scanBlocked = (entry, now) => Boolean(entry.blockedAt) && now - entry.blockedAt < SCAN_RETRY_MS;

  const imageNote = (n) => (n === 1 ? "[note: 1 image in this file is not in the text yet]" : `[note: ${n} images in this file are not in the text yet]`);
  const pageNote = (n) => (n === 1 ? "[note: 1 page of this file is an image and not in the text yet]" : `[note: ${n} pages of this file are images and not in the text yet]`);

  // Handwritten keys do get misread ("(-∞, 2]" came back as "(-∞,-2]"). Measured
  // on that key: without this note the coach told a correct student they were
  // wrong 3 times in 5; with it, 0 in 5.
  const KEY_NOTE =
    "[note: this answer key was read by eye and can be misread, most often a minus sign, a bracket or an exponent. " +
    "Work each problem out yourself. If your answer and the key differ, trust the math, not the key, " +
    "and never mark the student wrong from the key alone.]";

  /** By-eye page blocks in page order, as they are shown to the coach. */
  function scannedBlocks(entry) {
    return Object.keys(entry.scanned)
      .map(Number)
      .sort((a, b) => a - b)
      .filter((n) => entry.scanned[n])
      .map((n) => `[page ${n}${entry.pages ? ` of ${entry.pages}` : ""}, read by eye]\n${entry.scanned[n]}`);
  }

  /**
   * The text for one file at this moment: note about what is not in it yet,
   * the doc/PDF text, then the extras (converted math, by-eye pages). Extras
   * are kept even when the base text is long, because they are the part a
   * plain read could not get. A doc that is fully scanned sends the scanned
   * pages instead (the transcription already has the words and the math).
   * An answer key read by eye opens with KEY_NOTE; it is added here, not
   * stored, so keys cached before the note existed get it too.
   */
  function composeText(entry, isKey) {
    const blocks = scannedBlocks(entry);
    const keyNote = isKey && blocks.length > 0 ? KEY_NOTE : "";
    const docDone = entry.kind === "gdoc" && entry.uncovered > 0 && entry.todo && entry.todo.length === 0 && blocks.length > 0;
    if (docDone) return { text: [keyNote, ...blocks].filter(Boolean).join("\n\n"), hasContent: true, cut: false };

    const waiting = entry.kind === "gdoc" ? entry.uncovered : (entry.todo || []).length;
    let waitingNote = "";
    if (waiting > 0 && needsScan(entry)) waitingNote = entry.kind === "gdoc" ? imageNote(waiting) : pageNote(waiting);
    const prefix = [keyNote, waitingNote].filter(Boolean).join("\n\n");
    const tail = [entry.math, ...blocks].filter(Boolean).join("\n\n");
    const hasContent = Boolean(entry.text || tail);
    if (!tail) return { text: prefix ? `${prefix}\n\n${entry.text}` : entry.text, hasContent, cut: false };
    const room = Math.max(0, LIMITS.perFile - prefix.length - tail.length - 4);
    const lead = `${prefix ? `${prefix}\n\n` : ""}${entry.text.slice(0, room)}`.trimEnd();
    return { text: lead ? `${lead}\n\n${tail}` : tail, hasContent, cut: entry.text.length > room };
  }

  /* ------------------------------------------------------------------ *
   * The reader
   * ------------------------------------------------------------------ */

  function create(deps) {
    const timeoutMs = deps.timeoutMs || LIMITS.timeoutMs;
    // Background scans run one job at a time; `scanning` (file id -> its running job) is what keeps a page from being read twice.
    let scanChain = Promise.resolve();
    const scanning = new Map();
    let openTurn = Promise.resolve();
    // Portal link lists already fetched this panel session, so a follow-up question does not ask the portal again.
    const listed = new Map();

    async function canReadDrive() {
      try {
        return Boolean(await deps.hasPermission());
      } catch {
        return false; // can't tell: treat as no
      }
    }

    /** An item's links: its own, plus (for finished Blackbaud work) its attached files from the portal tab. */
    async function listLinks(item, run) {
      const own = Array.isArray(item.links) ? item.links : [];
      const attachedKnown = own.some((l) => l && l.attached);
      const rawId = String((item.raw && item.raw.assignment_id) ?? "");
      const needsPortal = item.hasAttachments && !attachedKnown && item.source === "blackbaud" && /^\d{1,12}$/.test(rawId);
      if (!needsPortal) return { links: own, failed: false };
      let fetched = listed.get(rawId);
      if (!fetched) {
        run.announce();
        try {
          fetched = (await deps.fetchAttachedLinks(rawId)) || [];
        } catch {
          fetched = [];
        }
        if (fetched.length) listed.set(rawId, fetched); // empty or failed answers are asked again next time
      }
      const seen = new Set();
      const links = [...fetched, ...own].filter((l) => l && !seen.has(l.url) && seen.add(l.url));
      return { links, failed: fetched.length === 0 };
    }

    /** Sort one assignment's links into readable files and plain skips. */
    function sortLinks(item, listing, run, found) {
      if (listing.failed) found.notes.push(rowFor(item, "attached files", "list", "failed", REASON.listing));
      const open = !isPastDue(item, run.now);
      for (const link of listing.links) {
        const kind = classifyLink(link);
        if (kind.kind === "skip") {
          found.notes.push(rowFor(item, titleFor(link.text, "Link", run), "link", "skipped", kind.reason));
          continue;
        }
        if (found.seen.has(kind.id)) continue; // same file on two assignments: once
        found.seen.add(kind.id);
        const word = kind.kind === "gdoc" ? "Google Doc" : "PDF";
        const title = titleFor(link.text, word, run);
        if (open && isSolutionSet(link.text)) {
          found.notes.push(rowFor(item, title, kind.kind, "skipped", REASON.openSolution));
        } else if (kind.kind === "pdf" && !run.permitted) {
          run.needsPermission = true;
          found.notes.push(rowFor(item, title, kind.kind, "skipped", REASON.needsPermission));
        } else {
          found.files.push({ id: kind.id, kind: kind.kind, title, item, open });
        }
      }
    }

    /** List attachments 4 assignments at a time until enough readable files are in hand. */
    async function findFiles(picked, run) {
      const found = { files: [], notes: [], seen: new Set() };
      const candidates = picked.slice(0, LIMITS.listed);
      for (let i = 0; i < candidates.length; i += LIMITS.batch) {
        const chunk = candidates.slice(i, i + LIMITS.batch);
        const listings = await Promise.all(chunk.map((item) => listLinks(item, run)));
        chunk.forEach((item, k) => sortLinks(item, listings[k], run, found));
        if (found.files.length >= LIMITS.files) break;
      }
      return found;
    }

    /* ---- cache ---- */

    function entryIsFresh(entry, kind, now) {
      return Boolean(entry) && entry.v === ENTRY_VERSION && entry.kind === kind && now - entry.at <= LIMITS.cacheDays * DAY_MS;
    }

    /** All cached entries for these files with ONE storage read; stale ones are dropped. */
    async function loadEntries(files, now) {
      const found = new Map();
      let stored = {};
      try {
        stored = (await deps.storage.get(files.map((f) => CACHE_PREFIX + f.id))) || {};
      } catch {
        stored = {}; // no cache this time: everything is a miss
      }
      const stale = [];
      for (const f of files) {
        const entry = stored[CACHE_PREFIX + f.id];
        if (entryIsFresh(entry, f.kind, now)) found.set(f.id, entry);
        else if (entry) stale.push(CACHE_PREFIX + f.id);
      }
      if (stale.length && deps.storage.remove) deps.storage.remove(stale).catch(() => {});
      return found;
    }

    async function loadEntry(file) {
      const map = await loadEntries([file], deps.now());
      return map.get(file.id) || null;
    }

    async function saveEntries(entries) {
      const obj = {};
      for (const [id, entry] of entries) obj[CACHE_PREFIX + id] = entry;
      if (!Object.keys(obj).length) return;
      try {
        await deps.storage.set(obj);
      } catch {
        /* a full or broken cache only costs a re-read next time */
      }
    }

    /* ---- reading one file ---- */

    const baseEntry = (kind, now) => ({ v: ENTRY_VERSION, at: now, kind, title: "", text: "", math: "", uncovered: 0, pages: 0, todo: [], scanned: {} });

    /** Read one file fresh. Returns { entry } (cacheable), or { failReason } (tried again next question). */
    async function readFresh(file, now, bytesHeld) {
      try {
        const entry = baseEntry(file.kind, now);
        if (file.kind === "gdoc") {
          const doc = await withTimeout(Promise.resolve(deps.readDoc(docUrl(file.id))), timeoutMs);
          const alts = Array.isArray(doc && doc.imageAlts) ? doc.imageAlts : [];
          const math = mathSection(alts);
          entry.title = String((doc && doc.title) || "").slice(0, 120);
          entry.text = String((doc && doc.text) || "").trim().slice(0, BASE_TEXT_CAP);
          entry.math = math.section;
          entry.uncovered = Math.max(0, (Number(doc && doc.images) || alts.length) - math.covered);
          entry.todo = entry.uncovered > 0 ? null : []; // null: find the doc's pages by exporting it once
        } else {
          const pdf = await withTimeout(Promise.resolve(deps.pdfText(driveUrl(file.id))), timeoutMs);
          const chars = Array.isArray(pdf && pdf.pageChars) ? pdf.pageChars : [];
          const text = String((pdf && pdf.text) || "").trim();
          const garbled = looksGarbled(text);
          entry.text = garbled ? "" : text.slice(0, BASE_TEXT_CAP);
          entry.pages = Number(pdf && pdf.pages) || chars.length;
          // An unreadable text layer is no text layer: every page is read by eye.
          entry.todo = garbled ? range(entry.pages) : chars.map((c, i) => (c < WEAK_PAGE_CHARS ? i + 1 : 0)).filter(Boolean);
          if (entry.todo.length && pdf.bytes) bytesHeld.set(file.id, pdf.bytes);
        }
        return { entry };
      } catch (err) {
        const reason = reasonFor(err);
        // "Not a PDF" will not change next time, so it is remembered; everything else is retried.
        if (reason === REASON.notPdf) return { entry: { ...baseEntry(file.kind, now), fail: reason } };
        return { failReason: reason };
      }
    }

    /** Read the missing files LIMITS.batch at a time, keeping relevance order. */
    async function readAll(files, now, bytesHeld) {
      const results = new Array(files.length);
      let next = 0;
      const worker = async () => {
        while (next < files.length) {
          const i = next++;
          results[i] = await readFresh(files[i], now, bytesHeld);
        }
      };
      await Promise.all(Array.from({ length: Math.min(LIMITS.batch, files.length) }, worker));
      return results;
    }

    /**
     * What happened to one file, from its entry: the text to send, one outcome,
     * and (for files still waiting on a by-eye read) whether a scan is queued.
     * `plan.left` is how many by-eye reads this question can still afford.
     */
    function judge(file, entry, run, plan) {
      if (entry.fail) return { outcome: "failed", reason: entry.fail };
      if (file.open && isSolutionSet(entry.title)) return { outcome: "skipped", reason: REASON.openSolution };
      const composed = composeText(entry, isSolutionSet(file.title) || isSolutionSet(entry.title));
      const waiting = needsScan(entry);
      if (!composed.hasContent) {
        if (!waiting) return { outcome: "failed", reason: REASON.noText };
        if (!run.permitted) {
          run.needsPermission = true;
          return { outcome: "skipped", reason: REASON.needsPermission };
        }
        if (scanBlocked(entry, run.now)) return { outcome: "failed", reason: REASON.scanBlocked };
        plan.queue.push(file);
        return { outcome: "pending", reason: scanReason(entry, run, plan) };
      }
      const sent = { text: composed.text, cut: composed.cut };
      if (!waiting) return { ...sent, outcome: "read" };
      if (!run.permitted) {
        run.needsPermission = true;
        return { ...sent, outcome: "read_partly", reason: REASON.mathPermission };
      }
      if (scanBlocked(entry, run.now)) return { ...sent, outcome: "read_partly", reason: REASON.scanBlocked };
      plan.queue.push(file);
      return { ...sent, outcome: "read_partly", reason: scanReason(entry, run, plan) };
    }

    /** Spend this question's by-eye budget in relevance order; a doc's page count is unknown until exported, so it takes what is left. */
    function scanReason(entry, run, plan) {
      const wanted = entry.todo === null ? plan.left : entry.todo.length;
      const planned = Math.min(wanted, plan.left);
      plan.left -= planned;
      if (run.scansStopped) return REASON.scanStopped;
      if (planned === 0 || (entry.todo !== null && planned < entry.todo.length)) return REASON.morePages;
      return entry.kind === "gdoc" ? REASON.scanMath : REASON.scanPages;
    }

    /** Server-shaped files plus one outcome row per file, under the 5000 / 60000 caps. */
    function buildFiles(chosen, judged) {
      const files = [];
      const rows = [];
      let used = 0;
      chosen.forEach((file, i) => {
        const j = judged[i];
        const row = (outcome, reason) => rowFor(file.item, file.title, file.kind, outcome, reason);
        if (j.text === undefined) return rows.push(row(j.outcome, j.reason));
        const room = LIMITS.total - used;
        if (room <= 0) return rows.push(row("skipped", REASON.overTotal));
        let text = j.text.slice(0, LIMITS.perFile);
        let truncated = j.cut || j.text.length > text.length;
        if (text.length > room) {
          text = text.slice(0, room);
          truncated = true;
        }
        used += text.length;
        files.push({
          assignment: cleanTitle(file.item.title),
          course: String(file.item.course || "").slice(0, 100),
          title: file.title,
          kind: file.kind,
          truncated,
          text,
        });
        const partly = j.outcome === "read" && truncated;
        rows.push(row(partly ? "read_partly" : j.outcome, partly ? REASON.cut : j.reason));
      });
      return { files, rows };
    }

    function buildReport(rows, matchedCourses) {
      const count = (...outcomes) => rows.filter((r) => outcomes.includes(r.outcome)).length;
      const report = {
        classes: (matchedCourses || []).map((c) => String(c).slice(0, 100)),
        files: rows.slice(0, REPORT_MAX),
        counts: { sent: count("read", "read_partly"), skipped: count("skipped"), failed: count("failed"), pending: count("pending") },
        note: REPORT_NOTE,
      };
      if (rows.length > REPORT_MAX) report.moreNotListed = rows.length - REPORT_MAX;
      return report;
    }

    /* ---- by-eye scans ---- */

    async function markBlocked(file) {
      const entry = await loadEntry(file);
      if (!entry) return;
      entry.blockedAt = deps.now();
      await saveEntries([[file.id, entry]]);
    }

    /** The file's bytes, fetched again (or exported, for a doc) when we no longer hold them. Null when it can't be opened. */
    async function bytesForScan(file, entry, bytesHeld) {
      const held = bytesHeld.get(file.id);
      if (held && entry.todo !== null) return held;
      try {
        const url = file.kind === "gdoc" ? exportUrl(file.id) : driveUrl(file.id);
        const fetched = await withTimeout(Promise.resolve(deps.pdfText(url)), timeoutMs);
        if (entry.todo === null) {
          entry.pages = Number(fetched.pages) || 0;
          entry.todo = range(entry.pages);
          await saveEntries([[file.id, entry]]);
        }
        return fetched.bytes;
      } catch {
        await markBlocked(file);
        return null;
      }
    }

    /**
     * Read this file's waiting pages by eye, LIMITS.batch at a time. `budget` is
     * shared by everything one question scans: { left, stopped }. All pages
     * update the same `entry` object, so two finishing together can't undo
     * each other's save.
     */
    async function scanFile(file, budget, bytesHeld) {
      const entry = await loadEntry(file);
      if (!entry || !needsScan(entry) || scanBlocked(entry, deps.now())) return;
      const bytes = await bytesForScan(file, entry, bytesHeld);
      if (!bytes) return;
      const pages = entry.todo.slice(0, budget.left);
      budget.left -= pages.length;
      // Only this question's few pages are rendered; images and bytes are never stored.
      const rendered = await deps.renderPages(bytes, pages);

      const readOne = async (page) => {
        const res = await deps.readPage(file.item, page.dataUrl, { page: page.page, pages: entry.pages, title: file.title });
        if (!res || res.error || !res.fromClaude) {
          budget.stopped = true; // the coach is struggling: the page stays waiting for the next question
          return;
        }
        const figures = (res.figures || []).map((x) => `[figure: ${x}]`);
        const text = res.blank ? "" : [res.text, ...figures].filter(Boolean).join("\n").trim();
        entry.scanned[page.page] = text.slice(0, PAGE_TEXT_CAP);
        entry.todo = entry.todo.filter((n) => n !== page.page);
        await saveEntries([[file.id, entry]]);
      };
      let next = 0;
      const worker = async () => {
        while (next < rendered.length && !budget.stopped) await readOne(rendered[next++]);
      };
      await Promise.all(Array.from({ length: Math.min(LIMITS.batch, rendered.length) }, worker));
    }

    /** Scan files in order. A file another question is already scanning is waited for, never scanned twice. */
    async function runScans(files, budget, bytesHeld) {
      for (const file of files) {
        if (budget.left <= 0 || budget.stopped) break;
        if (scanning.has(file.id)) {
          await scanning.get(file.id);
          continue;
        }
        // A scan that throws leaves its pages waiting; the next question tries again.
        const job = scanFile(file, budget, bytesHeld).catch(() => {});
        scanning.set(file.id, job);
        await job;
        scanning.delete(file.id);
      }
    }

    /**
     * Start this question's scans. The assignment it names goes first, at once;
     * the rest wait their turn in the background. Resolves when the named
     * assignment is done or the wait is up, whichever is sooner.
     */
    async function startScans(plan, named, budget, bytesHeld, onNamed) {
      const first = plan.queue.filter((f) => named.has(f.item));
      const rest = plan.queue.filter((f) => !named.has(f.item));
      const firstJob = runScans(first, budget, bytesHeld);
      scanChain = scanChain.then(() => firstJob).then(() => runScans(rest, budget, bytesHeld)).catch(() => {});
      if (!first.length) return false;
      onNamed(cleanTitle(first[0].item.title));
      await withTimeout(firstJob, deps.waitMs || LIMITS.waitMs).catch(() => {});
      return true;
    }

    /** Open every chosen file we have no cached copy of. Returns { entries, failures, bytesHeld }. */
    async function readMisses(chosen, run) {
      const entries = await loadEntries(chosen, run.now); // one cache read for every candidate
      const misses = chosen.filter((f) => !entries.has(f.id));
      const bytesHeld = new Map();
      const failures = new Map();
      if (!misses.length) return { entries, failures, bytesHeld };
      run.announce();
      const fresh = await readAll(misses, run.now, bytesHeld);
      const toSave = [];
      misses.forEach((f, i) => {
        if (fresh[i].entry) {
          entries.set(f.id, fresh[i].entry);
          toSave.push([f.id, fresh[i].entry]);
        } else {
          failures.set(f.id, fresh[i].failReason);
        }
      });
      await saveEntries(toSave);
      return { entries, failures, bytesHeld };
    }

    /**
     * One question opens files at a time. Two at once would both miss the cache,
     * and the slower one would save a blank entry over pages already scanned.
     */
    async function inTurn(work) {
      const before = openTurn;
      let done;
      openTurn = new Promise((resolve) => { done = resolve; });
      await withTimeout(before, timeoutMs).catch(() => {}); // a stuck question must not block the next one
      try {
        return await work();
      } finally {
        done();
      }
    }

    async function forQuestion({ assignments = [], matchedCourses = [], focus = null, messages = [], onReading = null } = {}) {
      const now = deps.now();
      const picked = pickAssignments(assignments, { matchedCourses, focus, messages, now });
      if (!picked.length) return { files: [], report: null, needsPermission: false };

      const run = {
        now,
        permitted: await canReadDrive(),
        needsPermission: false,
        scansStopped: false,
        counters: {},
        announce: once(() => onReading && onReading(readingLine(matchedCourses, focus))),
      };
      const { found, chosen, opened } = await inTurn(async () => {
        const files = await findFiles(picked, run);
        const kept = files.files.slice(0, LIMITS.files);
        return { found: files, chosen: kept, opened: await readMisses(kept, run) };
      });
      const { failures, bytesHeld } = opened;
      const overLimit = found.files.slice(LIMITS.files).map((f) => rowFor(f.item, f.title, f.kind, "skipped", REASON.overLimit));
      const judgeAll = (entries, plan) =>
        chosen.map((f) => (failures.has(f.id) ? { outcome: "failed", reason: failures.get(f.id) } : judge(f, entries.get(f.id), run, plan)));

      const plan = { left: LIMITS.scans, queue: [] };
      let judged = judgeAll(opened.entries, plan);
      const budget = { left: LIMITS.scans, stopped: false };
      const numbers = numbersAsked(messages);
      const named = new Set(picked.filter((a) => a === focus || titleHasNumber(a, numbers)));
      const announceNamed = once((title) => onReading && onReading(`Reading ${title} by eye…`));
      const waited = await startScans(plan, named, budget, bytesHeld, announceNamed);
      if (waited) {
        // Scanned pages were saved as they arrived, so judge again from the cache.
        run.scansStopped = budget.stopped;
        const latest = new Map([...opened.entries, ...(await loadEntries(chosen, now))]);
        judged = judgeAll(latest, { left: budget.left, queue: [] });
      }
      const built = buildFiles(chosen, judged);
      const rows = [...built.rows, ...overLimit, ...found.notes];
      return { files: built.files, report: buildReport(rows, matchedCourses), needsPermission: run.needsPermission };
    }

    return { forQuestion, scansIdle: () => scanChain };
  }

  FA.coursework = {
    LIMITS,
    GOOGLE_FILE_ORIGINS,
    classifyLink,
    isSolutionSet,
    pickAssignments,
    readingLine,
    mathmlToText,
    looksGarbled,
    create,
  };
})();
