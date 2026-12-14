/**
 * website/study.js - The Study tab: saved guides first, then "Make my guide"
 * for the picked assignment. Flow: honest gates (coach, files, cache), a
 * preview of exactly what gets sent, "Making your guide…", then the guide
 * is saved and opened.
 *
 * Reads assignment files from the cached assignmentMeta but never writes it
 * (R2); guides go to their own keys through FA.site.store.
 */
(() => {
  const FA = globalThis.FA;
  const site = (FA.site = FA.site || {});

  const MSG = {
    checking: "Checking the coach…",
    connect: "Connect the coach in the sidebar first (⚙ → coach server)",
    oldServer: "This coach server can't make study guides. Switch to the hosted coach in the sidebar (⚙ → coach server).",
    noFiles: "Add files in the sidebar first (📎)",
    nothing: "Nothing to study yet. Open the sidebar on your school portal first.",
    filesChanged: "Your files changed. Check them again.",
    deleted: "This guide was deleted.",
  };

  // One Study tab, one state. The job is the guide being made right now:
  // everything it needs is copied in before the first await, so switching
  // assignments mid-request can't change where the guide is saved (R1).
  const state = {
    mode: "pick", // "pick" | "preview" | "reading"
    pickId: null,
    selected: null, // file keys ticked in the preview (null = default)
    // The files the preview showed, frozen when it opened. Send uses exactly
    // these, never a fresh read of the sidebar's files (review 1).
    snapshot: null, // {assignmentId, files, sig}
    job: null,
    // Every notice about a guide carries guideId at the top level (review 4).
    // {kind: "ready", guideId, guide, saved, saveWarning, title} | {kind: "error", text, job}
    // | {kind: "missing", guideId} | {kind: "damaged", guideId}
    notice: null,
    guide: null,
    saveWarning: "",
  };
  let root = null;
  let ctx = null;
  let statusBox = null;
  let previewCtl = null; // {refresh} for the open preview, so updates keep focus

  const SG = () => FA.studyGuide;
  const ranked = () => (ctx && ctx.data ? ctx.data.ranked : []);
  const currentAssignment = () => ranked().find((a) => a.id === state.pickId) || null;
  const filesOf = (a) => {
    const files = a && ctx.data.meta && ctx.data.meta[a.id] ? ctx.data.meta[a.id].files : null;
    return Array.isArray(files) ? files : [];
  };

  /** Why the coach can't make a guide right now, as a sentence, or null. */
  function coachGate() {
    if (!site.coachSettled) return MSG.checking;
    if (FA.coachBrain !== "claude") return MSG.connect;
    const methods = FA.bridgeHealth && FA.bridgeHealth.methods;
    if (!Array.isArray(methods) || !methods.includes("studyGuide")) return MSG.oldServer;
    return null;
  }

  /** The first thing stopping a guide, as a sentence, or null when it can be made. */
  function gateFor(a) {
    const coach = coachGate();
    if (coach) return coach;
    if (!a) return MSG.nothing;
    if (!SG().usableFiles(filesOf(a)).length) return MSG.noFiles;
    return null;
  }

  /**
   * The coach config whose /health passed with studyGuide listed, or null.
   * The guide request goes to exactly this {url, token} (review 2).
   */
  function pinBridge() {
    if (coachGate()) return null;
    const h = FA.bridgeHealth;
    if (!h || !h.sig || !h.bridge || !h.bridge.url) return null;
    return Object.freeze({ sig: h.sig, bridge: Object.freeze({ url: String(h.bridge.url), token: String(h.bridge.token || "") }) });
  }

  /**
   * Last check before anything leaves: settings still name the pinned
   * server + code, and the current probe is that same, passing one. A
   * stale, failed or newer probe means don't send.
   */
  async function stillPinned(pin) {
    let settings = null;
    try {
      ({ settings } = await chrome.storage.local.get("settings"));
    } catch {
      return false;
    }
    const now = pinBridge();
    return Boolean(pin && now && now.sig === pin.sig && FA.bridgeSig(settings && settings.bridgeUrl, settings && settings.bridgeToken) === pin.sig);
  }

  /** The usable files as plain copies, and a fingerprint to spot any change. */
  function liveFiles(a) {
    return SG().usableFiles(filesOf(a)).map((f) => Object.freeze({ id: f.id, title: f.title, text: f.text }));
  }
  const filesSig = (files) => JSON.stringify(files.map((f) => [f.id == null ? null : String(f.id), String(f.title || ""), f.text]));

  /** True when the sidebar's files no longer match what the preview showed. */
  function snapshotStale() {
    const snap = state.snapshot;
    const a = currentAssignment();
    return !snap || !a || String(a.id) !== snap.assignmentId || filesSig(liveFiles(a)) !== snap.sig;
  }

  /* ------------------------------- drawing ------------------------------- */

  function line(text, className) {
    return site.el("p", { text, className });
  }

  function drawStatus() {
    const lines = [];
    if (state.job) {
      lines.push(line("Making your guide…", "making"), line("This can take a minute.", "muted"));
    }
    const n = state.notice;
    if (n && n.kind === "ready") {
      // An unsaved guide says so right away, not only after Open (review 4).
      const text = n.saved ? `Your guide for ${n.title} is ready.` : `Made your guide for ${n.title} but couldn't save it. ${n.saveWarning}`;
      lines.push(
        site.el("div", { className: n.saved ? "notice" : "notice error" }, [
          line(text),
          site.button("Open", "btn chip-btn", () => openReady(n)),
        ])
      );
    } else if (n && (n.kind === "missing" || n.kind === "damaged")) {
      lines.push(
        site.el("div", { className: "notice error" }, [
          line(n.kind === "damaged" ? "This guide is damaged." : "Couldn't open this guide."),
          site.button("Delete", "btn chip-btn", () => removeGuide(n.guideId)),
        ])
      );
    } else if (n && n.kind === "error" && (!n.job || n.job.assignment.id === state.pickId)) {
      // A failure with a job belongs to that assignment: shown only while
      // it is picked, so Try again can't look like it is for another (review 3).
      lines.push(
        site.el("div", { className: "notice error" }, [
          line(n.text),
          // Try again resends the same captured job, never different files (R5),
          // and only while the coach can take it (review 2).
          n.job && !coachGate()
            ? site.button("Try again", "btn chip-btn", () => {
                state.notice = null;
                send(n.job);
              })
            : null,
        ])
      );
    }
    if (state.mode === "pick") {
      const gate = gateFor(currentAssignment());
      if (gate) lines.push(line(gate, "gate"));
    }
    statusBox.replaceChildren(...lines);
    statusBox.hidden = lines.length === 0;
  }

  function draw() {
    if (!root) return;
    if (!statusBox) {
      statusBox = site.el("div", { id: "study-status", className: "status", attrs: { "aria-live": "polite", role: "status" } });
    }
    if (state.mode === "reading" && state.guide) return drawReader();
    if (state.mode === "preview" && state.snapshot && currentAssignment()) return drawPreview();
    state.mode = "pick";
    state.snapshot = null;
    previewCtl = null;
    drawPick();
  }

  function drawPick() {
    const { el, button } = site;
    const items = ranked();
    if (!items.some((a) => a.id === state.pickId)) state.pickId = items.length ? items[0].id : null;
    const a = currentAssignment();

    const saved = el("section", { id: "saved-guides", className: "saved" });
    saved.hidden = true;
    fillSaved(saved);

    const make = el("section", { className: "card make" }, [el("h2", { text: "Make a study guide" })]);
    if (items.length) {
      const select = el("select", { id: "study-pick", attrs: { "aria-label": "Assignment" } }, items.map((x) => {
        const opt = el("option", { text: x.course ? `${x.title} (${x.course})` : x.title });
        opt.value = x.id;
        return opt;
      }));
      select.value = state.pickId;
      select.addEventListener("change", () => {
        state.pickId = select.value;
        state.selected = null;
        draw();
      });
      make.append(select);
    }
    if (a && !gateFor(a)) {
      const b = button("Make my guide", "btn primary", openPreview, "make-guide");
      b.disabled = Boolean(state.job); // one guide at a time
      make.append(b);
    }

    drawStatus();
    root.replaceChildren(statusBox, saved, make);
  }

  async function fillSaved(box) {
    let list = [];
    try {
      list = await site.store.list();
    } catch {
      list = [];
    }
    if (!box.isConnected || !list.length) return;
    const { el, button } = site;
    const rows = list.map((e) => {
      const row = el("li", { className: "saved-guide" }, [
        el("div", { className: "saved-text" }, [
          el("div", { className: "saved-title", text: e.title || "Study guide" }),
          el("div", { className: "muted", text: [e.assignmentTitle || e.course, shortDate(e.createdAt)].filter(Boolean).join(" · ") }),
        ]),
        el("div", { className: "row" }, [
          button("Open", "btn chip-btn open-guide", () => openSaved(e.guideId)),
          button("Delete", "btn ghost chip-btn delete-guide", () => removeGuide(e.guideId)),
        ]),
      ]);
      row.dataset.id = e.guideId;
      for (const b of row.querySelectorAll("button")) b.dataset.id = e.guideId;
      return row;
    });
    box.replaceChildren(el("h2", { text: "Your guides" }), el("ul", { className: "saved-list" }, rows));
    box.hidden = false;
  }

  function shortDate(ms) {
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  /** Freeze the files now: the preview shows them and Send sends them (review 1). */
  function openPreview() {
    if (state.job) return;
    const a = currentAssignment();
    if (!a) return;
    const files = Object.freeze(liveFiles(a));
    state.snapshot = Object.freeze({ assignmentId: String(a.id), files, sig: filesSig(files) });
    // A fresh preview replaces this assignment's old Try again: the student
    // is now choosing files again, so an older frozen send must not go out
    // behind it (round 2, item 1). Other assignments' notices are untouched.
    const n = state.notice;
    if (n && n.kind === "error" && n.job && n.job.assignment.id === String(a.id)) state.notice = null;
    state.mode = "preview";
    state.selected = null;
    draw();
  }

  function drawPreview() {
    const { el, button } = site;
    const a = currentAssignment();
    const files = state.snapshot.files;
    const first = SG().previewSources(files, state.selected);
    if (!state.selected) state.selected = new Set(first.rows.filter((r) => r.selected).map((r) => r.id));

    const sizeById = new Map();
    const rows = first.rows.map((r) => {
      const box = el("input", { attrs: { type: "checkbox" } });
      box.checked = r.selected;
      box.dataset.id = r.id;
      box.addEventListener("change", () => {
        if (box.checked) state.selected.add(r.id);
        else state.selected.delete(r.id);
        refresh();
      });
      const size = el("span", { className: "source-chars muted" });
      sizeById.set(r.id, size);
      return el("li", { className: "source-row" }, [el("label", {}, [box, el("span", { className: "source-name", text: r.title }), size])]);
    });

    const total = el("p", { id: "preview-total" });
    const warn = el("p", { className: "gate", text: `Pick up to ${SG().LIMITS.maxSources} files.` });
    const coachLine = el("p", { id: "preview-coach", className: "gate" });
    const stale = el("div", { id: "preview-stale", className: "notice error" }, [
      line(MSG.filesChanged),
      button("Check again", "btn chip-btn", openPreview, "preview-recheck"),
    ]);
    const sendBtn = button("Send", "btn primary", () => send(), "send-guide");

    // Re-plan on every tick and update in place (keeps keyboard focus), so
    // the sizes and the total always equal what Send will send. Also runs
    // when the files or the coach settings change while the preview is open.
    function refresh() {
      const pv = SG().previewSources(files, state.selected);
      for (const r of pv.rows) {
        sizeById.get(r.id).textContent = r.selected ? `about ${r.sendChars.toLocaleString()} characters` : "Not sent";
      }
      total.textContent = `About ${pv.totalSend.toLocaleString()} characters in all`;
      const tooMany = pv.selectedCount > SG().LIMITS.maxSources;
      warn.hidden = !tooMany;
      const changed = snapshotStale();
      stale.hidden = !changed;
      const gate = coachGate();
      coachLine.textContent = gate || "";
      coachLine.hidden = !gate;
      sendBtn.disabled = pv.selectedCount === 0 || tooMany || changed || Boolean(gate);
    }
    refresh();
    previewCtl = { refresh };

    const preview = el("section", { id: "preview", className: "card preview" }, [
      el("h2", { text: "We'll send these files to your coach" }),
      el("p", { className: "muted", text: a.title }),
      el("ul", { className: "source-list" }, rows),
      total,
      warn,
      coachLine,
      stale,
      el("div", { className: "row" }, [
        sendBtn,
        button("Back", "btn ghost", () => {
          state.mode = "pick";
          draw();
        }, "preview-back"),
      ]),
    ]);

    drawStatus();
    root.replaceChildren(statusBox, preview);
  }

  function drawReader() {
    let article;
    try {
      article = site.renderGuide(state.guide, {
        onBack: closeReader,
        onDelete: (g) => removeGuide(g.guideId),
      });
    } catch {
      // Belt and braces behind the store's check: a guide the reader can't
      // draw becomes a notice with Delete, never a broken page (review 7).
      const guideId = state.guide && state.guide.guideId;
      state.mode = "pick";
      state.guide = null;
      state.saveWarning = "";
      state.notice = { kind: "damaged", guideId };
      drawPick();
      return;
    }
    const parts = [statusBox];
    if (state.saveWarning) {
      parts.push(site.el("p", { id: "save-warning", className: "notice error", text: `Made your guide but couldn't save it. ${state.saveWarning}` }));
    }
    parts.push(article);
    drawStatus();
    root.replaceChildren(...parts);
  }

  function closeReader() {
    state.mode = "pick";
    state.guide = null;
    state.saveWarning = "";
    draw();
  }

  /** Delete after a confirm; works from the saved list and from the reader. */
  async function removeGuide(guideId) {
    if (!window.confirm("Delete this guide?")) return;
    try {
      await site.store.remove(guideId);
    } catch (err) {
      state.notice = { kind: "error", text: SG().errorMessage(err), job: null };
      draw();
      return;
    }
    if (state.notice && state.notice.guideId === guideId) state.notice = null;
    if (state.mode === "reading" && state.guide && state.guide.guideId === guideId) closeReader();
    else draw();
  }

  function openReader(guide, saveWarning) {
    state.mode = "reading";
    state.guide = guide;
    state.saveWarning = saveWarning || "";
    draw();
  }

  async function openSaved(guideId) {
    let g = null;
    try {
      g = await site.store.getListed(guideId);
    } catch (err) {
      state.notice = err && err.code === "damaged" ? { kind: "damaged", guideId } : { kind: "error", text: SG().errorMessage(err), job: null };
      draw();
      return;
    }
    if (g) {
      state.notice = null;
      openReader(g, "");
    } else {
      state.notice = { kind: "missing", guideId };
      draw();
    }
  }

  /**
   * Open a ready notice's guide. A saved one is read back first, so a
   * guide deleted elsewhere never shows from memory (round 2, item 5), and
   * only if the index still lists it and its record is real (round 3, item
   * 5: a change event this tab missed). A guide that couldn't be saved
   * lives only in memory, so it opens as is.
   */
  async function openReady(n) {
    if (!n.saved) {
      state.notice = null;
      openReader(n.guide, n.saveWarning);
      return;
    }
    let g = null;
    try {
      g = await site.store.getListed(n.guideId);
    } catch (err) {
      if (state.notice !== n) return;
      state.notice = err && err.code === "damaged" ? { kind: "damaged", guideId: n.guideId } : { kind: "error", text: SG().errorMessage(err), job: null };
      draw();
      return;
    }
    if (state.notice !== n) return; // something else happened meanwhile
    if (g) {
      state.notice = null;
      openReader(g, "");
    } else {
      state.notice = { kind: "error", text: MSG.deleted, job: null };
      draw();
    }
  }

  /* ------------------------------- making ------------------------------- */

  /**
   * Copy everything the guide needs, synchronously, before any await (R1).
   * The files are the preview's frozen snapshot; if the sidebar's files
   * changed since, there is no job (review 1).
   */
  function captureJob() {
    const a = currentAssignment();
    const snap = state.snapshot;
    if (!a || !snap || snapshotStale()) return null;
    const selectedIds = state.selected ? [...state.selected] : null;
    return Object.freeze({
      assignment: Object.freeze({ id: String(a.id), title: String(a.title || ""), course: String(a.course || "") }),
      files: snap.files,
      selectedIds,
    });
  }

  function send(retryJob) {
    if (state.job) return; // one at a time: a double click sends once
    const job = retryJob || captureJob();
    // Pin the coach config now; a fresh Send and Try again both need a
    // passing probe that lists studyGuide (review 2).
    const pin = pinBridge();
    if (!job || !pin) {
      draw();
      return;
    }
    state.job = job;
    state.notice = null;
    state.mode = "pick";
    state.snapshot = null;
    previewCtl = null;
    draw();
    run(job, pin);
  }

  async function run(job, pin) {
    let guide = null;
    try {
      const { request, names } = await SG().buildRequest({ assignment: job.assignment, files: job.files, selectedIds: job.selectedIds });
      // Hashing awaited, so settings may have changed meanwhile: check again
      // right before dispatch. No await between this check and the fetch.
      if (!(await stillPinned(pin))) {
        const err = new Error("coach settings changed");
        err.code = "coach-changed";
        throw err;
      }
      const result = await FA.coach.studyGuide(request, { bridge: pin.bridge });
      guide = SG().makeGuide({ request, names, result, assignment: job.assignment, now: Date.now() });
    } catch (err) {
      // Never retry with different files on our own (R5): say it, offer Try again.
      state.job = null;
      state.notice = { kind: "error", text: SG().errorMessage(err), job };
      if (err && err.code === "coach-changed" && site.recheckCoach) site.recheckCoach();
      draw();
      return;
    }

    let saveWarning = "";
    try {
      await site.store.save(guide);
    } catch (err) {
      saveWarning = SG().errorMessage(err);
    }
    state.job = null;
    const stillHere = site.current === "study" && state.mode === "pick" && state.pickId === job.assignment.id;
    if (stillHere) {
      openReader(guide, saveWarning);
    } else {
      state.notice = { kind: "ready", guideId: guide.guideId, guide, saved: !saveWarning, saveWarning, title: job.assignment.title };
      draw();
    }
  }

  /**
   * Drop a notice whose saved guide is gone: deleted in this tab, its key
   * removed elsewhere, or missing from the index (review 4). A guide that
   * was never saved has nothing to lose, so its notice stays.
   */
  async function dropDeletedNotice(removed) {
    const n = state.notice;
    if (!n || !n.guideId || (n.kind === "ready" && !n.saved)) return;
    let gone = removed.includes(n.guideId);
    if (!gone) {
      try {
        gone = !(await site.store.list()).some((e) => e.guideId === n.guideId);
      } catch {
        return;
      }
    }
    if (gone && state.notice === n) {
      state.notice = null;
      if (statusBox) drawStatus();
    }
  }

  /* ------------------------------- entry ------------------------------- */

  site.study = {
    /**
     * ctx.reason: "nav" (tab opened, maybe with opts.assignmentId), "coach"
     * (coach check settled), "data" (cache or files changed) or "guides"
     * (the saved list changed; notices are handled by guidesChanged). Only
     * "nav" may move the student out of a preview or a guide they're
     * reading.
     */
    render(rootEl, c) {
      root = rootEl;
      ctx = c;
      if (c.reason === "nav") {
        if (c.opts && c.opts.assignmentId != null) {
          state.pickId = String(c.opts.assignmentId);
          state.selected = null;
          state.mode = "pick";
        } else if (state.mode === "preview") {
          state.mode = "pick";
        }
      } else if (state.mode === "preview") {
        // Files or coach changed under an open preview: update it in place.
        // A change disables Send; it never swaps in the new files (review 1, 2).
        if (previewCtl) previewCtl.refresh();
        drawStatus();
        return;
      } else if (state.mode !== "pick" || (c.reason === "guides" && state.job)) {
        return;
      }
      draw();
    },
    /**
     * A guide key or the index changed. Runs whatever tab is showing, so a
     * guide deleted while the student is on Home can't come back from a
     * ready notice later (round 2, item 5).
     */
    guidesChanged(removed) {
      dropDeletedNotice(Array.isArray(removed) ? removed : []);
    },
    isBusy() {
      return Boolean(state.job) || state.mode === "reading";
    },
  };
})();
