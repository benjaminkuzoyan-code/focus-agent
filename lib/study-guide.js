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
  // Right after the address: "(" or an identifier character means code (A@B.T.dot(x)).
  const CODE_NEXT_RE = /^[\p{L}\p{N}\p{M}_$(]/u;

  function redactEmail(match, offset, whole) {
    const at = match.indexOf("@");
    const run = match.slice(at + 1);
    const domain = run.replace(/[.-]+$/, ""); // a full stop ending the sentence is not part of it
    const tail = run.slice(domain.length);
    if (!tail && CODE_NEXT_RE.test(whole.slice(offset + match.length, offset + match.length + 2))) return match;
    const labels = domain.split(".");
    if (labels.length < 2 || labels.length > 10 || !labels.every((l) => LABEL_RE.test(l))) return match;
    if (!TLD_RE.test(labels[labels.length - 1])) return match;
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

  /**
   * Which saved guides to drop to make room for `guide` (R3). Retention is
   * by age and size, not by "assignment done" (a new guide on old work must
   * survive): keep the newest perAssignment - 1 others for this assignment,
   * then drop the oldest guides overall until everything fits the byte
   * budget. The guide being saved is never a candidate.
   */
  function pickEvictions(index, guide, bytes, orphanBytes = 0) {
    const others = Object.entries(index)
      .filter(([id, e]) => id !== guide.guideId && isPlainObject(e))
      .map(([id, e]) => ({ id, createdAt: Number(e.createdAt) || 0, bytes: Number(e.bytes) || 0, assignmentId: e.assignmentId }))
      .sort((a, b) => a.createdAt - b.createdAt); // oldest first
    const evict = new Set();

    const sameAssignment = others.filter((o) => o.assignmentId === guide.assignmentId);
    const extra = sameAssignment.length - (LIMITS.perAssignment - 1);
    for (const o of sameAssignment.slice(0, Math.max(0, extra))) evict.add(o.id);

    // Orphans still on disk count until a sweep removes them (review 5).
    let total = bytes + orphanBytes + others.filter((o) => !evict.has(o.id)).reduce((n, o) => n + o.bytes, 0);
    for (const o of others) {
      if (total <= LIMITS.budgetBytes) break;
      if (evict.has(o.id)) continue;
      evict.add(o.id);
      total -= o.bytes;
    }
    return [...evict];
  }

  /**
   * Guides live in their own keys, never in assignmentMeta (R2):
   *   fa-guide:<guideId>  one guide record
   *   fa-guides-index     {[guideId]: {assignmentId, assignmentTitle, course, title, createdAt, bytes}}
   * Every write runs inside the "fa-guides" Web Lock so two website tabs
   * can't clobber the index. No locks means no writes (fail closed).
   */
  function createStore({ storage, locks, now = () => Date.now() } = {}) {
    async function readIndex() {
      const got = await storage.get(INDEX_KEY);
      const idx = got ? got[INDEX_KEY] : null;
      return isPlainObject(idx) ? { ...idx } : {};
    }
    function locked(fn) {
      if (!locks || typeof locks.request !== "function") return Promise.reject(coded("no-locks", "Web Locks are not available"));
      return locks.request(LOCK_NAME, fn);
    }

    /** Every fa-guide:* key on disk. getKeys() when Chrome has it (no values read), else get(null). */
    async function storedGuideKeys() {
      let all;
      if (typeof storage.getKeys === "function") all = await storage.getKeys();
      else all = Object.keys((await storage.get(null)) || {});
      return (Array.isArray(all) ? all : []).filter((k) => typeof k === "string" && k.startsWith(GUIDE_PREFIX));
    }

    /**
     * Remove up to LIMITS.sweepMax guide keys the index doesn't list
     * (left by a failed remove after an eviction or a Delete). Call only
     * while holding the lock. A failed remove leaves them for next time;
     * leftBytes is what the ones still on disk take, for the budget.
     */
    async function sweepLocked(idx) {
      const orphans = (await storedGuideKeys()).filter((k) => !Object.prototype.hasOwnProperty.call(idx, k.slice(GUIDE_PREFIX.length)));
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
      let leftBytes = 0;
      if (left.length) {
        const got = (await storage.get(left)) || {};
        for (const k of left) if (k in got) leftBytes += utf8Bytes(JSON.stringify(got[k]));
      }
      return { removed, left, leftBytes };
    }

    return {
      async list() {
        const idx = await readIndex();
        return Object.entries(idx)
          .filter(([id, e]) => isId(id) && isPlainObject(e))
          .map(([guideId, e]) => ({ guideId, ...e }))
          .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
      },

      /** The saved guide, null when there is none, or code "damaged" when it can't be shown (review 7). */
      async get(guideId) {
        if (!isId(guideId)) return null;
        const key = GUIDE_PREFIX + guideId;
        const got = await storage.get(key);
        const g = got ? got[key] : undefined;
        if (g === undefined || g === null) return null;
        if (!isSavedGuide(g) || g.guideId !== guideId) throw coded("damaged", "saved guide is damaged");
        return g;
      },

      async save(guide) {
        if (!looksLikeGuide(guide)) throw coded("invalid", "not a guide record");
        const bytes = utf8Bytes(JSON.stringify(guide));
        if (bytes > LIMITS.budgetBytes) throw coded("too-big", "guide is larger than the whole guide budget");
        return locked(async () => {
          const idx = await readIndex();
          // Sweep first so leftovers from earlier failed removes are gone or
          // at least counted. A sweep that can't read keys never blocks a save.
          let orphanBytes = 0;
          try {
            orphanBytes = (await sweepLocked(idx)).leftBytes;
          } catch {
            orphanBytes = 0;
          }
          const evicted = pickEvictions(idx, guide, bytes, orphanBytes);
          const next = { ...idx };
          delete next[guide.guideId];
          for (const id of evicted) delete next[id];
          next[guide.guideId] = {
            assignmentId: guide.assignmentId,
            assignmentTitle: guide.assignmentTitle,
            course: guide.course,
            title: String(guide.result.title || ""),
            createdAt: guide.createdAt ?? now(),
            bytes,
          };
          // One set call: if it fails, neither the guide nor the index changed
          // and nothing was evicted. Old keys go only after it succeeds.
          await storage.set({ [GUIDE_PREFIX + guide.guideId]: guide, [INDEX_KEY]: next });
          if (evicted.length) {
            try {
              await storage.remove(evicted.map((id) => GUIDE_PREFIX + id));
            } catch {
              // The index is already right; the leftover key is unindexed, so
              // the next sweep removes it (and counts it until then).
            }
          }
          return { bytes, evicted };
        });
      },

      /**
       * Delete a guide. The index entry goes first, so even if removing the
       * record fails the guide is gone for the student and the sweep that
       * runs right after (or the next one) removes the record.
       */
      async remove(guideId) {
        if (!isId(guideId)) return;
        return locked(async () => {
          const idx = await readIndex();
          if (Object.prototype.hasOwnProperty.call(idx, guideId)) {
            delete idx[guideId];
            await storage.set({ [INDEX_KEY]: idx });
          }
          try {
            await storage.remove(GUIDE_PREFIX + guideId);
          } catch {
            // Unindexed now: the sweep below or a later one removes it.
          }
          try {
            await sweepLocked(idx);
          } catch {
            // Cleanup only; Delete already did its job.
          }
        });
      },

      /** Remove orphan guide keys under the lock. The website runs it once at start. */
      sweep() {
        return locked(async () => sweepLocked(await readIndex()));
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
