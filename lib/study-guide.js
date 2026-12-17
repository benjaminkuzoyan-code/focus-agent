/**
 * lib/study-guide.js - Pure helpers for study guides: build a studyGuide
 * request from a student's saved files, check the coach's reply against
 * the server's own rules, turn refs back into quoted excerpts, and store
 * guides in their own keys under a Web Lock.
 *
 * No chrome, fetch or DOM in here. Storage, locks, time, ids and
 * crypto.subtle are passed in, so everything runs offline in node tests
 * (scripts/test-study-guide.js).
 *
 * Every length and offset is in Unicode code points (Array.from), because
 * that is what the server (Python len) counts. "😀" is one, not two.
 */
(() => {
  const FA = (globalThis.FA = globalThis.FA || {});

  const LIMITS = Object.freeze({
    maxSources: 8,
    // The server admits 24,000, but explanationVariant later gets only
    // 6,000 input tokens. Half the ceiling keeps a picture possible (R5).
    maxTotalChars: 12000,
    maxTopic: 200,
    maxScopeRef: 128,
    perAssignment: 3,
    budgetBytes: 2000000,
    idMax: 128,
    sweepMax: 50, // orphan keys removed per sweep, so one sweep stays quick
    maxPlaceholders: 50, // once this many leftover keys can't be removed, new saves are refused (round 4)

  });

  // practiceFirst is on because "Try first" is a locked feature (D4).
  const DEFAULT_PREFERENCES = Object.freeze({ format: "conciseText", detail: "standard", practiceFirst: true, freeText: "" });
  const FORMATS = ["conciseText", "visual", "workedExample"];
  const DETAILS = ["brief", "standard", "detailed"];

  const ID_RE = /^[A-Za-z0-9_.-]{1,128}$/;
  // JS whitespace plus the few extra characters Python's str.strip removes,
  // so "blank" here is never looser than the server's idea of blank.
  const SPACE_RE = /[\s\x1c-\x1f\x85]/;
  const SPACES_RE = /[\s\x1c-\x1f\x85]/g;
  const CONTROL_RE = /[\x00-\x1f\x7f]/g;
  const MAX_SAFE = Number.MAX_SAFE_INTEGER;

  const INDEX_KEY = "fa-guides-index";
  const GUIDE_PREFIX = "fa-guide:";
  const LOCK_NAME = "fa-guides";

  /* ----------------------------- small helpers ----------------------------- */

  function coded(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
  }

  /** Replace lone surrogates with U+FFFD so the hash, offsets and server agree. */
  function wellFormed(value) {
    const s = String(value ?? "");
    if (typeof s.toWellFormed === "function") return s.toWellFormed();
    return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "�");
  }

  // name@host.tld. Emails are never needed to study, so they never leave (review 6).
  // Names and id-like numbers in file text are a separate, product-wide call.
  //
  // One bounded, greedy candidate (RFC sizes: 64-char local part, 253-char
  // domain), then plain checks in redactEmail. The domain run takes every
  // letter, digit, dot and hyphen it can, so the regex never backtracks into
  // a shorter "domain" (that is how A@np.linalg.inv(B) used to become
  // [email](B)), and a long unbroken run in a file stays fast. Letters and
  // marks are any script, so user@bücher.example is caught too.
  const EMAIL_RE = /[\p{L}\p{N}\p{M}._%+-]{1,64}@[\p{L}\p{N}\p{M}.-]{1,253}/gu;
  const LABEL_RE = /^[\p{L}\p{N}\p{M}-]{1,63}$/u;
  // The last label is a real top-level domain: letters (any script) or punycode (xn--p1ai).
  const TLD_RE = /^(?:\p{L}[\p{L}\p{M}]{1,62}|xn--[a-z0-9-]{1,59})$/iu;
  // Top-level domains a real address plausibly ends in (round 3, item 2).
  // Any 2-letter label (country codes) and any xn-- label count too.
  const REAL_TLDS = new Set([
    "com", "org", "net", "edu", "gov", "mil", "int", "io", "co", "info", "biz", "me",
    "app", "dev", "school", "k12", "xyz", "online", "site", "tech", "academy", "education", "email",
  ]);
  const isRealTld = (label) => {
    const l = label.toLowerCase();
    return REAL_TLDS.has(l) || l.length === 2 || l.startsWith("xn--");
  };

  /**
   * Redact one EMAIL_RE match. The only code exemption (round 3, item 2):
   * the match is immediately followed by "(" (a call, A@np.eye(3)) and its
   * last label is not a plausible real TLD. teacher@school.edu(office hours)
   * is still redacted. Code like x@self.weight with nothing after it gets
   * over-redacted on purpose: privacy in prose wins.
   */
  function redactEmail(match, offset, whole) {
    const at = match.indexOf("@");
    const run = match.slice(at + 1);
    const domain = run.replace(/[.-]+$/, ""); // a full stop ending the sentence is not part of it
    const tail = run.slice(domain.length);
    const labels = domain.split(".");
    if (labels.length < 2 || labels.length > 10 || !labels.every((l) => LABEL_RE.test(l))) return match;
    const last = labels[labels.length - 1];
    // A listed TLD counts even with digits in it (k12, round 4).
    if (!TLD_RE.test(last) && !REAL_TLDS.has(last.toLowerCase())) return match;
    const calledNext = !tail && whole[offset + match.length] === "(";
    if (calledNext && !isRealTld(last)) return match;
    return "[email]" + tail;
  }
  const redactEmails = (s) => String(s).replace(EMAIL_RE, redactEmail);

  /** The file text we plan from: well-formed, emails swapped for [email]. Offsets count this text. */
  const sendableText = (value) => redactEmails(wellFormed(value));

  const codePoints = (s) => Array.from(s);
  const cpLength = (s) => Array.from(s).length;
  const cut = (s, max) => codePoints(s).slice(0, max).join("");
  const isBlank = (s) => typeof s !== "string" || s.replace(SPACES_RE, "") === "";
  const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const hasExactKeys = (v, keys) => isPlainObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(v, k));
  const isInt = (v, min = 0) => Number.isInteger(v) && v >= min && v <= MAX_SAFE;
  const isId = (v) => typeof v === "string" && ID_RE.test(v);
  /** Non-blank string of at most `max` code points, like the server's _guide_text. */
  const isText = (v, max) => typeof v === "string" && !isBlank(v) && cpLength(v) <= max;

  function utf8Bytes(s) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(s).length;
    return unescape(encodeURIComponent(s)).length;
  }

  function defaultNewId(prefix) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }

  /* ------------------------------ choosing files ------------------------------ */

  /** Files a guide can be made from: real text, not still loading, no read error. Attach order kept. */
  function usableFiles(files) {
    if (!Array.isArray(files)) return [];
    return files.filter((f) => isPlainObject(f) && !f.error && !f.loading && typeof f.text === "string" && !isBlank(f.text));
  }

  /** Stable key for a file in the preview and selection (its id, or its place in the list). */
  function fileKey(file, index) {
    return file.id != null && String(file.id) !== "" ? String(file.id) : `#${index}`;
  }

  /**
   * Fair split of the send budget: smallest files first, each gets at most
   * an equal share of what is left, so one huge PDF can't crowd out a short
   * worksheet. Emails are redacted first, so start/end and the hash describe
   * the redacted text. Leading whitespace is skipped (start counts it). Output keeps
   * the input order; files that would get nothing are left out.
   */
  function planSources(files, { maxTotal = LIMITS.maxTotalChars, maxSources = LIMITS.maxSources } = {}) {
    const picked = usableFiles(files)
      .slice(0, maxSources)
      .map((file) => {
        const chars = codePoints(sendableText(file.text));
        let lead = 0;
        while (lead < chars.length && SPACE_RE.test(chars[lead])) lead += 1;
        return { file, chars, lead, avail: chars.length - lead };
      });

    const take = new Array(picked.length).fill(0);
    const smallestFirst = picked.map((_, i) => i).sort((a, b) => picked[a].avail - picked[b].avail || a - b);
    let remaining = Math.max(0, Math.floor(maxTotal));
    let left = smallestFirst.length;
    for (const i of smallestFirst) {
      const share = Math.floor(remaining / left);
      take[i] = Math.min(picked[i].avail, share);
      remaining -= take[i];
      left -= 1;
    }

    const out = [];
    picked.forEach((p, i) => {
      if (take[i] <= 0) return;
      const text = p.chars.slice(p.lead, p.lead + take[i]).join("");
      out.push({ file: p.file, start: p.lead, end: p.lead + take[i], text });
    });
    return out;
  }

  /**
   * What the preview shows. `selectedIds` null/undefined means the default:
   * the first LIMITS.maxSources usable files. sendChars comes from the same
   * planSources call buildRequest uses, so the preview equals what is sent.
   */
  function previewSources(files, selectedIds) {
    const usable = usableFiles(files);
    const keys = usable.map(fileKey);
    const chosen = selectedIds == null ? new Set(keys.slice(0, LIMITS.maxSources)) : new Set(Array.from(selectedIds, String));
    const selectedFiles = usable.filter((f, i) => chosen.has(keys[i]));
    const plan = planSources(selectedFiles);
    const sendByFile = new Map(plan.map((p) => [p.file, cpLength(p.text)]));
    const rows = usable.map((f, i) => ({
      id: keys[i],
      title: String(f.title || "Your file"),
      chars: cpLength(sendableText(f.text)),
      sendChars: sendByFile.get(f) || 0,
      selected: chosen.has(keys[i]),
    }));
    return {
      rows,
      totalSend: rows.reduce((n, r) => n + r.sendChars, 0),
      selectedCount: selectedFiles.length,
    };
  }

  /** Wire-safe, unique source ids from local file ids; f<index> (1-based) when empty or taken (R4). */
  function wireIds(files) {
    const used = new Set();
    return (files || []).map((f, i) => {
      let id = String(f?.id ?? "").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, LIMITS.idMax);
      if (!id || used.has(id)) {
        id = `f${i + 1}`;
        let n = 2;
        while (used.has(id)) id = `f${i + 1}_${n++}`;
      }
      used.add(id);
      return id;
    });
  }

  /* --------------------------------- scope --------------------------------- */

  /** School year label; August starts a new year ("2026-2027" from Aug 2026 to Jul 2027). */
  function schoolYearLabel(nowMs) {
    const d = new Date(nowMs);
    const startYear = d.getMonth() >= 7 ? d.getFullYear() : d.getFullYear() - 1;
    return `${startYear}-${startYear + 1}`;
  }

  /** A course label the server accepts: no control chars, no emails (round 2, item 2), trimmed, at most 128 code points. */
  function cleanRef(value) {
    const s = redactEmails(wellFormed(value).replace(CONTROL_RE, "")).trim();
    return cut(s, LIMITS.maxScopeRef).trim();
  }

  /** Course name and school year only. Never a student id (Hard rules). */
  function scopeFor(assignment, nowMs) {
    return { courseRef: cleanRef(assignment?.course) || "Class", schoolYearRef: schoolYearLabel(nowMs) };
  }

  function normalizePreferences(p) {
    const src = isPlainObject(p) ? p : {};
    return {
      format: FORMATS.includes(src.format) ? src.format : DEFAULT_PREFERENCES.format,
      detail: DETAILS.includes(src.detail) ? src.detail : DEFAULT_PREFERENCES.detail,
      practiceFirst: typeof src.practiceFirst === "boolean" ? src.practiceFirst : DEFAULT_PREFERENCES.practiceFirst,
      freeText: typeof src.freeText === "string" ? cut(wellFormed(src.freeText), 500) : DEFAULT_PREFERENCES.freeText,
    };
  }

  /* ------------------------------ the request ------------------------------ */

  /** First 16 hex chars of SHA-256 over the UTF-8 excerpt (R4). */
  async function sourceVersion(text, subtle = globalThis.crypto?.subtle) {
    if (!subtle) throw coded("no-crypto", "crypto.subtle is not available");
    const bytes = new TextEncoder().encode(text);
    const digest = new Uint8Array(await subtle.digest("SHA-256", bytes));
    return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  /**
   * Build the exact studyGuide envelope. Only excerpts, the topic, the
   * preferences and a course + school-year label go out; no ids, names,
   * URLs or file metadata (the wire objects reject extra keys anyway).
   * Returns the request plus display names kept OFF the wire.
   */
  async function buildRequest({ assignment, files, selectedIds, preferences, now, newId = defaultNewId, subtle } = {}) {
    const nowMs = typeof now === "function" ? now() : Number.isFinite(now) ? now : Date.now();
    const usable = usableFiles(files);
    const chosen = selectedIds == null ? usable : usable.filter((f, i) => Array.from(selectedIds, String).includes(fileKey(f, i)));
    const plan = planSources(chosen);
    if (!plan.length) throw coded("no-files", "no usable files to send");

    const ids = wireIds(plan.map((p) => p.file));
    const sources = [];
    const names = {};
    for (let i = 0; i < plan.length; i++) {
      const p = plan[i];
      sources.push({ sourceId: ids[i], version: await sourceVersion(p.text, subtle), page: null, start: p.start, end: p.end, text: p.text });
      names[ids[i]] = String(p.file.title || "Your file");
    }

    const requestId = String(newId("sg"));
    if (!isId(requestId)) throw coded("invalid", "request id is not wire-safe");
    const request = {
      schemaVersion: 1,
      requestId,
      inputRevision: 1,
      learningContext: { sources, preferences: normalizePreferences(preferences), scope: scopeFor(assignment, nowMs) },
      // The topic is redacted before the cut, so a cut can't leave half an address behind.
      payload: { topic: cut(redactEmails(wellFormed(assignment?.title ?? "")), LIMITS.maxTopic), sourceIds: sources.map((s) => s.sourceId), acceptedTargetIds: [] },
    };
    return { request, names };
  }

  /* ------------------------------- the reply ------------------------------- */

  /**
   * Mirror of the server's _validate_study_guide: closed key sets, limits in
   * code points, integers that are real integers (true is not 1), and every
   * ref inside a source we sent. Throws code "invalid"; never returns a
   * partly valid result.
   */
  function validateResult(result, sources) {
    const fail = (why) => {
      throw coded("invalid", `invalid study guide: ${why}`);
    };
    const sent = Array.isArray(sources) ? sources : [];
    const list = (v, min, max, ok) => Array.isArray(v) && v.length >= min && v.length <= max && v.every(ok);
    const ref = (r) =>
      hasExactKeys(r, ["sourceId", "version", "page", "start", "end"]) &&
      isInt(r.start) &&
      isInt(r.end, 1) &&
      (r.page === null || isInt(r.page, 1)) &&
      sent.some((s) => s.sourceId === r.sourceId && s.version === r.version && s.page === r.page && s.start <= r.start && r.start < r.end && r.end <= s.end);
    const refs = (v) => list(v, 1, 8, ref);
    const recall = (q) => hasExactKeys(q, ["question", "answer", "refs"]) && isText(q.question, 300) && isText(q.answer, 800) && refs(q.refs);
    const concept = (c) =>
      hasExactKeys(c, ["id", "title", "explanation", "workedExample", "recallQuestions", "refs", "targetIds"]) &&
      isId(c.id) &&
      isText(c.title, 200) &&
      isText(c.explanation, 2000) &&
      isText(c.workedExample, 2000) &&
      refs(c.refs) &&
      // We never send accepted targets, so no concept may claim one.
      Array.isArray(c.targetIds) &&
      c.targetIds.length === 0 &&
      list(c.recallQuestions, 1, 3, recall);

    if (!hasExactKeys(result, ["title", "objectives", "concepts", "coverageGaps"])) fail("keys");
    if (!isText(result.title, 200)) fail("title");
    if (!list(result.objectives, 1, 8, (s) => isText(s, 300))) fail("objectives");
    if (!list(result.coverageGaps, 0, 8, (s) => isText(s, 500))) fail("coverageGaps");
    if (!list(result.concepts, 1, 8, concept)) fail("concepts");
    if (new Set(result.concepts.map((c) => c.id)).size !== result.concepts.length) fail("duplicate concept ids");
    return result;
  }

  /** The reply must echo our requestId and inputRevision before its result counts (R1). */
  function checkReply(reply, request) {
    if (!isPlainObject(reply) || reply.requestId !== request?.requestId || reply.inputRevision !== request?.inputRevision) {
      throw coded("mismatch", "coach reply does not match this request");
    }
    return validateResult(reply.result, request.learningContext.sources);
  }

  /** The quoted excerpt a ref points at, or null if it doesn't point inside a saved source. */
  function resolveRef(ref, sources) {
    if (!isPlainObject(ref) || !Array.isArray(sources)) return null;
    const s = sources.find((x) => x && x.sourceId === ref.sourceId && x.version === ref.version && x.page === ref.page);
    if (!s || !isInt(ref.start) || !isInt(ref.end) || ref.start < s.start || ref.end > s.end || ref.start >= ref.end) return null;
    return codePoints(String(s.text)).slice(ref.start - s.start, ref.end - s.start).join("");
  }

  /**
   * The saved guide record. Sources, scope, preferences, topic and requestId
   * are copied from the request it was made with, never recomputed (R4), so
   * a later explanationVariant can send the exact same excerpts.
   */
  function makeGuide({ request, names, result, assignment, guideId, now } = {}) {
    const id = guideId == null ? defaultNewId("guide") : String(guideId);
    if (!isId(id)) throw coded("invalid", "guide id is not wire-safe");
    const ctx = request.learningContext;
    return {
      schemaVersion: 1,
      guideId: id,
      revision: 1,
      assignmentId: String(assignment?.id ?? ""),
      assignmentTitle: String(assignment?.title ?? ""),
      course: String(assignment?.course ?? ""),
      createdAt: typeof now === "function" ? now() : Number.isFinite(now) ? now : Date.now(),
      requestId: request.requestId,
      topic: request.payload.topic,
      scope: { ...ctx.scope },
      preferences: { ...ctx.preferences },
      sources: ctx.sources.map((s) => ({ ...s })),
      sourceNames: { ...(names || {}) },
      result,
    };
  }

  /* ------------------------------ guide store ------------------------------ */

  const looksLikeGuide = (g) => isPlainObject(g) && isId(g.guideId) && isPlainObject(g.result) && Array.isArray(g.sources);

  /** One frozen wire source: exact keys, wire-safe ids, offsets that match its text in code points. */
  const isSource = (s) =>
    hasExactKeys(s, ["sourceId", "version", "page", "start", "end", "text"]) &&
    isId(s.sourceId) &&
    isId(s.version) &&
    (s.page === null || isInt(s.page, 1)) &&
    isInt(s.start) &&
    isInt(s.end, 1) &&
    typeof s.text === "string" &&
    s.end - s.start === cpLength(s.text);

  /**
   * A saved record the reader can show without throwing (review 7): its
   * sources are well formed and its result passes the same validator a
   * fresh reply does, refs included. Storage can be edited or corrupted,
   * so nothing read back is trusted.
   */
  function isSavedGuide(g) {
    if (!looksLikeGuide(g)) return false;
    if (g.sources.length < 1 || g.sources.length > LIMITS.maxSources || !g.sources.every(isSource)) return false;
    if (g.sourceNames != null && !isPlainObject(g.sourceNames)) return false;
    try {
      validateResult(g.result, g.sources);
    } catch {
      return false;
    }
    return true;
  }

  // A deleted or evicted record is first overwritten with null (a
  // tombstone) and only then removed. Until the remove lands, "null" is
  // what it takes on disk: 4 bytes.
  const TOMBSTONE_BYTES = 4;

  /**
   * Which saved guides to drop to make room for `guide` (R3). Retention is
   * by age and size, not by "assignment done" (a new guide on old work must
   * survive): keep the newest perAssignment - 1 others for this assignment,
   * then drop the oldest guides overall until everything fits the byte
   * budget. The guide being saved is never a candidate. `total` is what
   * the guide keys will take after the write, each evicted record counted
   * as its tombstone; above the budget means there is no room.
   */
  function pickEvictions(index, guide, bytes, leftoverBytes = 0) {
    const others = Object.entries(index)
      .filter(([id, e]) => id !== guide.guideId && isPlainObject(e))
      .map(([id, e]) => ({ id, createdAt: Number(e.createdAt) || 0, bytes: Number(e.bytes) || 0, assignmentId: e.assignmentId }))
      .sort((a, b) => a.createdAt - b.createdAt); // oldest first
    const evict = new Set();
    let total = bytes + leftoverBytes + others.reduce((n, o) => n + o.bytes, 0);
    const drop = (o) => {
      evict.add(o.id);
      total += TOMBSTONE_BYTES - o.bytes;
    };

    const sameAssignment = others.filter((o) => o.assignmentId === guide.assignmentId);
    const extra = sameAssignment.length - (LIMITS.perAssignment - 1);
    for (const o of sameAssignment.slice(0, Math.max(0, extra))) drop(o);

    // Leftovers still on disk count until a sweep removes them (review 5).
    for (const o of others) {
      if (total <= LIMITS.budgetBytes) break;
      if (!evict.has(o.id)) drop(o);
    }
    return { evict: [...evict], total };
  }

  /** One index entry: the fields the saved list and the budget read, with the right types. */
  const isIndexEntry = (e) =>
    isPlainObject(e) &&
    typeof e.assignmentId === "string" &&
    typeof e.assignmentTitle === "string" &&
    typeof e.course === "string" &&
    typeof e.title === "string" &&
    Number.isFinite(e.createdAt) &&
    isInt(e.bytes);
  const isIndex = (idx) => isPlainObject(idx) && Object.entries(idx).every(([id, e]) => isId(id) && isIndexEntry(e));

  function entryFor(guide, bytes) {
    return {
      assignmentId: String(guide.assignmentId ?? ""),
      assignmentTitle: String(guide.assignmentTitle ?? ""),
      course: String(guide.course ?? ""),
      title: String(guide.result?.title || ""),
      createdAt: Number.isFinite(guide.createdAt) ? guide.createdAt : 0,
      bytes,
    };
  }

  /**
   * Guides live in their own keys, never in assignmentMeta (R2):
   *   fa-guide:<guideId>  one guide record, or null (a tombstone: deleted or evicted)
   *   fa-guides-index     {[guideId]: {assignmentId, assignmentTitle, course, title, createdAt, bytes}}
   * Every write runs inside the "fa-guides" Web Lock so two website tabs
   * can't clobber the index. No locks means no writes (fail closed).
   *
   * Every change the student can see is ONE storage.set() (round 3, items
   * 1 and 3): a save writes the new record, the new index and a null for
   * each evicted record together; a Delete writes the new index and a null
   * record together. remove() runs afterwards and is only cleanup. Chromium
   * applies one set() as a single LevelDB WriteBatch, and a quota failure
   * applies none of it. That is verified implementation behavior, not a
   * documented chrome.storage promise. A null record is never rebuilt into
   * the index, so a failed cleanup can't bring a deleted guide back.
   */
  function createStore({ storage, locks, now = () => Date.now() } = {}) {
    const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

    /** {idx, damaged, missing}. A present but invalid index is damaged; an absent one is missing. */
    async function readIndex() {
      const got = await storage.get(INDEX_KEY);
      const idx = got ? got[INDEX_KEY] : undefined;
      if (idx === undefined) return { idx: {}, damaged: false, missing: true };
      if (isIndex(idx)) return { idx: { ...idx }, damaged: false, missing: false };
      return { idx: null, damaged: true, missing: false };
    }
    function locked(fn) {
      if (!locks || typeof locks.request !== "function") return Promise.reject(coded("no-locks", "Web Locks are not available"));
      return locks.request(LOCK_NAME, fn);
    }

    /**
     * Every fa-guide:* key on disk. getKeys() when Chrome has it (no values
     * read), else get(null). If the keys can't be listed, nothing that
     * depends on them may run (code "keys-failed", round 2, item 3).
     */
    async function storedGuideKeys() {
      let all;
      try {
        if (typeof storage.getKeys === "function") all = await storage.getKeys();
        else all = Object.keys((await storage.get(null)) || {});
      } catch {
        throw coded("keys-failed", "couldn't list saved guide keys");
      }
      return (Array.isArray(all) ? all : []).filter((k) => typeof k === "string" && k.startsWith(GUIDE_PREFIX));
    }

    /** UTF-8 bytes of the records under `keys` that are still on disk (a null counts as 4). */
    async function bytesOf(keys) {
      if (!keys.length) return 0;
      let got;
      try {
        got = (await storage.get(keys)) || {};
      } catch {
        throw coded("keys-failed", "couldn't read saved guides");
      }
      let n = 0;
      for (const k of keys) if (k in got) n += utf8Bytes(JSON.stringify(got[k]));
      return n;
    }

    /**
     * Remove up to LIMITS.sweepMax guide keys the index doesn't list
     * (tombstones, or records left by older versions). Call only while
     * holding the lock, and only with a valid index. A failed remove leaves
     * them for next time; left and leftBytes are what is still on disk,
     * for the budget and the placeholder cap.
     */
    async function sweepLocked(idx) {
      const orphans = (await storedGuideKeys()).filter((k) => !hasOwn(idx, k.slice(GUIDE_PREFIX.length)));
      if (!orphans.length) return { removed: [], left: [], leftBytes: 0 };
      const batch = orphans.slice(0, LIMITS.sweepMax);
      let removed = [];
      try {
        await storage.remove(batch);
        removed = batch;
      } catch {
        // Still unindexed, so the next sweep tries again.
      }
      const left = orphans.filter((k) => !removed.includes(k));
      return { removed, left, leftBytes: await bytesOf(left) };
    }

    /** A record the index may list: real (not a null tombstone), readable, stored under its own id. */
    const isRebuildable = (g, key) => g !== null && isSavedGuide(g) && g.guideId === key.slice(GUIDE_PREFIX.length);

    /** Every guide key with its record, read under the lock. */
    async function readRecordsLocked() {
      const keys = await storedGuideKeys();
      let got;
      try {
        got = keys.length ? (await storage.get(keys)) || {} : {};
      } catch {
        throw coded("keys-failed", "couldn't read saved guides");
      }
      return { keys: keys.filter((k) => k in got), got };
    }

    /**
     * Rebuild the index from the records that pass the same check a reader
     * uses (round 2, item 4). Null records (tombstones) are never rebuilt
     * (round 3, item 3); they and invalid records are left alone here and
     * only counted. Call only while holding the lock.
     */
    async function rebuildLocked({ keys, got }) {
      const idx = {};
      const left = [];
      let leftBytes = 0;
      for (const k of keys) {
        const g = got[k];
        const bytes = utf8Bytes(JSON.stringify(g));
        if (isRebuildable(g, k)) {
          idx[g.guideId] = entryFor(g, bytes);
        } else {
          left.push(k);
          leftBytes += bytes;
        }
      }
      await storage.set({ [INDEX_KEY]: idx });
      return { idx, left, leftBytes };
    }

    /**
     * The index to work from, under the lock. A damaged index, or a missing
     * one while readable records survive (round 3, item 4), is rebuilt
     * first, and that call skips its sweep; normal sweeps run from the next
     * call on. A missing index with nothing to rebuild (no records, or only
     * nulls and junk) is an empty install, and the sweep tidies it.
     * leftKeys and leftBytes are the unindexed keys still on disk.
     */
    async function openLocked({ sweep = true } = {}) {
      const read = await readIndex();
      if (read.damaged || read.missing) {
        const records = await readRecordsLocked();
        const live = records.keys.some((k) => isRebuildable(records.got[k], k));
        if (read.damaged || live) {
          const { idx, left, leftBytes } = await rebuildLocked(records);
          return { idx, leftKeys: left.length, leftBytes, rebuilt: true, swept: { removed: [], left, leftBytes } };
        }
      }
      if (!sweep) return { idx: read.idx, leftKeys: 0, leftBytes: 0, rebuilt: false, swept: null };
      const swept = await sweepLocked(read.idx);
      return { idx: read.idx, leftKeys: swept.left.length, leftBytes: swept.leftBytes, rebuilt: false, swept };
    }

    /** The saved guide, null when there is none (or a tombstone), or code "damaged" when it can't be shown (review 7). */
    async function get(guideId) {
      if (!isId(guideId)) return null;
      const key = GUIDE_PREFIX + guideId;
      const got = await storage.get(key);
      const g = got ? got[key] : undefined;
      if (g === undefined || g === null) return null;
      if (!isSavedGuide(g) || g.guideId !== guideId) throw coded("damaged", "saved guide is damaged");
      return g;
    }

    return {
      /** The saved list, newest first. A damaged or missing index lists nothing until a locked call rebuilds it. */
      async list() {
        const { idx, damaged } = await readIndex();
        if (damaged) return [];
        return Object.entries(idx)
          .map(([guideId, e]) => ({ guideId, ...e }))
          .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      },

      get,

      /**
       * A guide only if the index lists it AND its record is real (round 3,
       * item 5). Both Open paths (ready notice and saved list, round 4) go
       * through this, so a record the index dropped (a change event this
       * tab missed) never shows.
       */
      getListed(guideId) {
        if (!isId(guideId)) return Promise.resolve(null);
        // Under the lock so no save or delete lands between the two reads (round 4).
        return locked(async () => {
          const { idx, damaged } = await readIndex();
          if (damaged || !hasOwn(idx, guideId)) return null;
          return get(guideId);
        });
      },

      /**
       * Save a guide in one write (round 3, item 1): sweep and count
       * leftovers, pick evictions, refuse if it still can't fit, then ONE
       * set() with the new record, the new index and a null for each
       * evicted record. If that set fails, nothing changed. Removing the
       * nulls afterwards is best effort; leftovers are capped at
       * LIMITS.maxPlaceholders so a broken remove() can't pile them up.
       */
      async save(guide) {
        if (!looksLikeGuide(guide)) throw coded("invalid", "not a guide record");
        const bytes = utf8Bytes(JSON.stringify(guide));
        if (bytes > LIMITS.budgetBytes) throw coded("too-big", "guide is larger than the whole guide budget");
        return locked(async () => {
          const { idx, leftKeys, leftBytes } = await openLocked();
          const { evict, total } = pickEvictions(idx, guide, bytes, leftBytes);
          if (total > LIMITS.budgetBytes) throw coded("no-room", "leftover guides that can't be removed leave no room");
          // The cap is about cleanup that keeps failing, not about how many
          // guides one save evicts: healthy storage removes those right after
          // (round 4). Delete stays allowed, but its leftovers count here too.
          if (leftKeys >= LIMITS.maxPlaceholders) throw coded("no-room", "too many old guides couldn't be removed");
          const next = { ...idx };
          for (const id of evict) delete next[id];
          delete next[guide.guideId];
          next[guide.guideId] = entryFor({ ...guide, createdAt: guide.createdAt ?? now() }, bytes);
          const patch = { [GUIDE_PREFIX + guide.guideId]: guide, [INDEX_KEY]: next };
          for (const id of evict) patch[GUIDE_PREFIX + id] = null;
          await storage.set(patch);
          if (evict.length) {
            try {
              await storage.remove(evict.map((id) => GUIDE_PREFIX + id));
            } catch {
              // Only cleanup: they are nulls now, and the next sweep retries.
            }
          }
          return { bytes, evicted: evict };
        });
      },

      /**
       * Delete a guide: the new index and a null record in one set()
       * (round 3, item 3), then a best-effort remove and a sweep. Even if
       * the remove fails, no rebuild can bring the guide back.
       */
      async remove(guideId) {
        if (!isId(guideId)) return;
        return locked(async () => {
          const { idx, rebuilt } = await openLocked({ sweep: false });
          const key = GUIDE_PREFIX + guideId;
          const got = await storage.get(key);
          const present = Boolean(got) && key in got && got[key] !== null;
          const next = { ...idx };
          if (hasOwn(idx, guideId) || present) {
            delete next[guideId];
            await storage.set({ [INDEX_KEY]: next, [key]: null });
          }
          try {
            await storage.remove(key);
          } catch {
            // A null placeholder now: the sweep below or a later one removes it.
          }
          if (rebuilt) return; // right after a rebuild, invalid records are left alone
          try {
            await sweepLocked(next);
          } catch {
            // Cleanup only; Delete already did its job.
          }
        });
      },

      /** Remove orphan guide keys under the lock (or rebuild a damaged or missing index). The website runs it once at start. */
      sweep() {
        return locked(async () => (await openLocked()).swept);
      },
    };
  }

  /* ------------------------------ plain words ------------------------------ */

  /**
   * A short first look at a long explanation (the reader's "More"). Cuts at
   * the last sentence end within `max` code points, else at a space with
   * "…", never inside an emoji.
   */
  function shortText(text, max = 220) {
    const s = String(text ?? "");
    const chars = codePoints(s);
    if (chars.length <= max) return { short: s, more: false };
    const floor = Math.floor(max / 3); // don't cut to a stub like "Dr."
    for (let i = max - 1; i >= floor; i--) {
      if (/[.!?]/.test(chars[i]) && SPACE_RE.test(chars[i + 1] || "")) return { short: chars.slice(0, i + 1).join(""), more: true };
    }
    for (let j = max; j >= floor; j--) {
      if (SPACE_RE.test(chars[j])) return { short: chars.slice(0, j).join("").trimEnd() + "…", more: true };
    }
    return { short: chars.slice(0, max - 1).join("") + "…", more: true };
  }

  /** A sentence a high-school student can act on, for any error on the guide path. */
  function errorMessage(err) {
    const msg = String(err?.message || "");
    const name = String(err?.name || "");
    if (name === "AbortError" || /abort/i.test(msg)) return "The coach took too long. Try again.";
    if (/quota/i.test(msg)) return "Storage is full. Delete an old guide and try again.";
    if (err?.code === "too-big") return "This guide is too big to save.";
    if (err?.code === "no-room") return "Couldn't make room to save it. Try again later.";
    if (err?.code === "keys-failed") return "Couldn't check your saved guides. Try again.";
    if (/authentication required/i.test(msg)) return "Your coach code didn't work. Check it in the sidebar (⚙ → coach server).";
    if (err?.code === "no-coach") return "Connect the coach in the sidebar first (⚙ → coach server)";
    if (err?.code === "coach-changed") return "Your coach settings changed. Try again.";
    if (name === "TypeError" || /failed to fetch|networkerror/i.test(msg)) return "Couldn't reach the coach. Check your internet and try again.";
    if (err?.code === "mismatch" || err?.code === "invalid") return "The coach sent back a guide we couldn't use. Try again.";
    // The server answers failures with one fixed, plain sentence: show it.
    if (name === "Error" && !err.code && msg && !isBlank(msg) && cpLength(msg) <= 200) return msg;
    return "Something went wrong. Try again.";
  }

  FA.studyGuide = {
    LIMITS,
    DEFAULT_PREFERENCES,
    usableFiles,
    fileKey,
    planSources,
    previewSources,
    wireIds,
    schoolYearLabel,
    scopeFor,
    sourceVersion,
    buildRequest,
    validateResult,
    redactEmails,
    checkReply,
    resolveRef,
    makeGuide,
    createStore,
    shortText,
    errorMessage,
  };
})();
