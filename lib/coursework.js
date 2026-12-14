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

  /** 1-3 digit numbers the student typed lately ("assignment 33"). */
  function numbersAsked(messages) {
    const recent = (Array.isArray(messages) ? messages : [])
      .filter((m) => m && m.role === "user")
      .slice(-3)
      .map((m) => String(m.text || ""))
      .join(" ");
    return new Set(recent.match(/(?<![\p{L}\p{N}])\d{1,3}(?![\p{L}\p{N}])/gu) || []);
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

  function rowFor(item, title, kind, outcome, reason) {
    const row = {
      assignment: String(item.title || "").slice(0, 180),
      course: String(item.course || "").slice(0, 100),
      title,
      kind,
      outcome,
    };
    if (reason) row.reason = reason;
    return row;
  }

  /* ------------------------------------------------------------------ *
   * The reader
   * ------------------------------------------------------------------ */

  function create(deps) {
    const timeoutMs = deps.timeoutMs || LIMITS.timeoutMs;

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
      run.announce();
      let fetched = [];
      try {
        fetched = (await deps.fetchAttachedLinks(rawId)) || [];
      } catch {
        fetched = [];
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

    async function readOne(file) {
      try {
        if (file.kind === "gdoc") {
          const doc = await withTimeout(Promise.resolve(deps.readDoc(docUrl(file.id))), timeoutMs);
          return { ok: true, text: String((doc && doc.text) || ""), docTitle: String((doc && doc.title) || "") };
        }
        const pdf = await withTimeout(Promise.resolve(deps.pdfText(driveUrl(file.id))), timeoutMs);
        return { ok: true, text: String((pdf && pdf.text) || ""), docTitle: "" };
      } catch (err) {
        return { ok: false, reason: reasonFor(err) };
      }
    }

    /** Read files LIMITS.batch at a time, keeping their relevance order. */
    async function readAll(chosen) {
      const results = new Array(chosen.length);
      let next = 0;
      const worker = async () => {
        while (next < chosen.length) {
          const i = next++;
          results[i] = await readOne(chosen[i]);
        }
      };
      await Promise.all(Array.from({ length: Math.min(LIMITS.batch, chosen.length) }, worker));
      return results;
    }

    /** Turn read results into server-shaped files plus one outcome row per file, under the 5000 / 60000 caps. */
    function buildFiles(chosen, results) {
      const files = [];
      const rows = [];
      let used = 0;
      chosen.forEach((file, i) => {
        const res = results[i];
        const row = (outcome, reason) => rowFor(file.item, file.title, file.kind, outcome, reason);
        if (!res.ok) return rows.push(row("failed", res.reason));
        if (file.open && isSolutionSet(res.docTitle)) return rows.push(row("skipped", REASON.openSolution));
        const full = res.text.trim();
        if (!full) return rows.push(row("failed", REASON.noText));
        const room = LIMITS.total - used;
        if (room <= 0) return rows.push(row("skipped", REASON.overTotal));
        let text = full.slice(0, LIMITS.perFile);
        let truncated = full.length > text.length;
        if (text.length > room) {
          text = text.slice(0, room);
          truncated = true;
        }
        used += text.length;
        files.push({
          assignment: String(file.item.title || "").slice(0, 180),
          course: String(file.item.course || "").slice(0, 100),
          title: file.title,
          kind: file.kind,
          truncated,
          text,
        });
        rows.push(truncated ? row("read_partly", REASON.cut) : row("read"));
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

    async function forQuestion({ assignments = [], matchedCourses = [], focus = null, messages = [], onReading = null } = {}) {
      const now = deps.now();
      const picked = pickAssignments(assignments, { matchedCourses, focus, messages, now });
      if (!picked.length) return { files: [], report: null, needsPermission: false };

      const run = {
        now,
        permitted: await canReadDrive(),
        needsPermission: false,
        counters: {},
        announce: once(() => onReading && onReading(readingLine(matchedCourses, focus))),
      };
      const found = await findFiles(picked, run);
      const chosen = found.files.slice(0, LIMITS.files);
      const overLimit = found.files.slice(LIMITS.files).map((f) => rowFor(f.item, f.title, f.kind, "skipped", REASON.overLimit));

      if (chosen.length) run.announce();
      const results = await readAll(chosen);
      const built = buildFiles(chosen, results);
      const rows = [...built.rows, ...overLimit, ...found.notes];
      return { files: built.files, report: buildReport(rows, matchedCourses), needsPermission: run.needsPermission };
    }

    return { forQuestion };
  }

  FA.coursework = {
    LIMITS,
    GOOGLE_FILE_ORIGINS,
    classifyLink,
    isSolutionSet,
    pickAssignments,
    readingLine,
    create,
  };
})();
