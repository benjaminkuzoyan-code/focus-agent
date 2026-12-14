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
  };

  // One Study tab, one state. The job is the guide being made right now:
  // everything it needs is copied in before the first await, so switching
  // assignments mid-request can't change where the guide is saved (R1).
  const state = {
    mode: "pick", // "pick" | "preview" | "reading"
    pickId: null,
    selected: null, // file keys ticked in the preview (null = default)
    job: null,
    notice: null, // {kind: "ready", guide, saveWarning, title} | {kind: "error", text, job} | {kind: "missing", guideId}
    guide: null,
    saveWarning: "",
  };
  let root = null;
  let ctx = null;
  let statusBox = null;

  const SG = () => FA.studyGuide;
  const ranked = () => (ctx && ctx.data ? ctx.data.ranked : []);
  const currentAssignment = () => ranked().find((a) => a.id === state.pickId) || null;
  const filesOf = (a) => {
    const files = a && ctx.data.meta && ctx.data.meta[a.id] ? ctx.data.meta[a.id].files : null;
    return Array.isArray(files) ? files : [];
  };

  /** The first thing stopping a guide, as a sentence, or null when it can be made. */
  function gateFor(a) {
    if (!site.coachSettled) return MSG.checking;
    if (FA.coachBrain !== "claude") return MSG.connect;
    const methods = FA.bridgeHealth && FA.bridgeHealth.methods;
    if (!Array.isArray(methods) || !methods.includes("studyGuide")) return MSG.oldServer;
    if (!a) return MSG.nothing;
    if (!SG().usableFiles(filesOf(a)).length) return MSG.noFiles;
    return null;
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
      lines.push(
        site.el("div", { className: "notice" }, [
          line(`Your guide for ${n.title} is ready.`),
          site.button("Open", "btn chip-btn", () => {
            state.notice = null;
            openReader(n.guide, n.saveWarning);
          }),
        ])
      );
    } else if (n && n.kind === "missing") {
      lines.push(
        site.el("div", { className: "notice error" }, [
          line("Couldn't open this guide."),
          site.button("Delete", "btn chip-btn", () => removeGuide(n.guideId)),
        ])
      );
    } else if (n && n.kind === "error") {
      lines.push(
        site.el("div", { className: "notice error" }, [
          line(n.text),
          // Try again resends the same captured job, never different files (R5).
          n.job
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
    if (state.mode === "preview" && currentAssignment() && !gateFor(currentAssignment())) return drawPreview();
    state.mode = "pick";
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

  function openPreview() {
    if (state.job) return;
    state.mode = "preview";
    state.selected = null;
    draw();
  }

  function drawPreview() {
    const { el, button } = site;
    const a = currentAssignment();
    const files = filesOf(a);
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
    const sendBtn = button("Send", "btn primary", () => send(), "send-guide");

    // Re-plan on every tick and update in place (keeps keyboard focus), so
    // the sizes and the total always equal what Send will send.
    function refresh() {
      const pv = SG().previewSources(files, state.selected);
      for (const r of pv.rows) {
        sizeById.get(r.id).textContent = r.selected ? `about ${r.sendChars.toLocaleString()} characters` : "Not sent";
      }
      total.textContent = `About ${pv.totalSend.toLocaleString()} characters in all`;
      const tooMany = pv.selectedCount > SG().LIMITS.maxSources;
      warn.hidden = !tooMany;
      sendBtn.disabled = pv.selectedCount === 0 || tooMany;
    }
    refresh();

    const preview = el("section", { id: "preview", className: "card preview" }, [
      el("h2", { text: "We'll send these files to your coach" }),
      el("p", { className: "muted", text: a.title }),
      el("ul", { className: "source-list" }, rows),
      total,
      warn,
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
    const parts = [statusBox];
    if (state.saveWarning) {
      parts.push(site.el("p", { id: "save-warning", className: "notice error", text: `Made your guide but couldn't save it. ${state.saveWarning}` }));
    }
    parts.push(
      site.renderGuide(state.guide, {
        onBack: closeReader,
        onDelete: (g) => removeGuide(g.guideId),
      })
    );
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
    const g = await site.store.get(guideId);
    if (g) {
      state.notice = null;
      openReader(g, "");
    } else {
      state.notice = { kind: "missing", guideId };
      draw();
    }
  }

  /* ------------------------------- making ------------------------------- */

  /** Copy everything the guide needs, synchronously, before any await (R1). */
  function captureJob() {
    const a = currentAssignment();
    if (!a) return null;
    const files = SG().usableFiles(filesOf(a)).map((f) => ({ id: f.id, title: f.title, text: f.text }));
    const selectedIds = state.selected ? [...state.selected] : null;
    return Object.freeze({
      assignment: Object.freeze({ id: String(a.id), title: String(a.title || ""), course: String(a.course || "") }),
      files,
      selectedIds,
    });
  }

  function send(retryJob) {
    if (state.job) return; // one at a time: a double click sends once
    const job = retryJob || captureJob();
    if (!job) return;
    state.job = job;
    state.notice = null;
    state.mode = "pick";
    draw();
    run(job);
  }

  async function run(job) {
    let guide = null;
    try {
      await site.coachReady;
      const { request, names } = await SG().buildRequest({ assignment: job.assignment, files: job.files, selectedIds: job.selectedIds });
      const result = await FA.coach.studyGuide(request);
      guide = SG().makeGuide({ request, names, result, assignment: job.assignment, now: Date.now() });
    } catch (err) {
      // Never retry with different files on our own (R5): say it, offer Try again.
      state.job = null;
      state.notice = { kind: "error", text: SG().errorMessage(err), job };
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
      state.notice = { kind: "ready", guide, saveWarning, title: job.assignment.title };
      draw();
    }
  }

  /* ------------------------------- entry ------------------------------- */

  site.study = {
    /**
     * ctx.reason: "nav" (tab opened, maybe with opts.assignmentId), "coach"
     * (coach check settled), "data" (cache or files changed) or "guides"
     * (the saved list changed). Only "nav" may move the student out of a
     * preview or a guide they're reading.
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
      } else if (state.mode !== "pick" || (c.reason === "guides" && state.job)) {
        return;
      }
      draw();
    },
    isBusy() {
      return Boolean(state.job) || state.mode === "reading";
    },
  };
})();
