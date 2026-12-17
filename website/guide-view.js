/**
 * website/guide-view.js - The study guide reader, plus the tiny DOM helper
 * the other website files share (this file loads first).
 *
 * Everything the coach wrote is untrusted text. It only ever goes into
 * textContent on nodes made with createElement, never into markup or an
 * attribute, so a guide can't inject anything into the page.
 */
(() => {
  const FA = globalThis.FA;
  const site = (FA.site = FA.site || {});

  /** createElement with text, a class, attributes and children. Text is always textContent. */
  function el(tag, opts = {}, children = []) {
    const node = document.createElement(tag);
    if (opts.className) node.className = opts.className;
    if (opts.id) node.id = opts.id;
    if (opts.text != null) node.textContent = String(opts.text);
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) node.setAttribute(k, String(v));
    }
    if (opts.onClick) node.addEventListener("click", opts.onClick);
    for (const child of children) {
      if (child) node.append(child);
    }
    return node;
  }

  function button(text, className, onClick, id) {
    return el("button", { text, className, id, attrs: { type: "button" }, onClick });
  }

  site.el = el;
  site.button = button;

  function savedDate(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  }

  const QUOTE_MAX = 280;

  function quoteOf(excerpt) {
    const chars = Array.from(excerpt);
    const body = chars.length > QUOTE_MAX ? chars.slice(0, QUOTE_MAX).join("") + "…" : excerpt;
    return `“${body}”`;
  }

  /** A button that shows or hides `target`, swapping its own label. */
  function toggle(label, openLabel, className, target, onOpen) {
    const b = button(label, className, () => {
      target.hidden = !target.hidden;
      b.textContent = target.hidden ? label : openLabel;
      b.setAttribute("aria-expanded", String(!target.hidden));
      if (!target.hidden && onOpen) onOpen();
    });
    b.setAttribute("aria-expanded", "false");
    return b;
  }

  function tryFirst(c) {
    const recalls = c.recallQuestions.map((q) => {
      const answer = el("p", { className: "answer", text: q.answer });
      answer.hidden = true; // never shown before the student asks (Hard rules)
      return el("div", { className: "recall" }, [
        el("p", { className: "recall-q", text: q.question }),
        toggle("Show answer", "Hide answer", "btn chip-btn show-answer", answer),
        answer,
      ]);
    });
    return el("div", { className: "try-first" }, [el("h4", { text: "Try first" }), ...recalls]);
  }

  function explanation(c) {
    const { short, more } = FA.studyGuide.shortText(c.explanation);
    const shortEl = el("p", { className: "short", text: short });
    if (!more) return el("div", { className: "explain" }, [shortEl]);
    const full = el("p", { className: "full", text: c.explanation });
    full.hidden = true;
    const moreBtn = button("More", "btn chip-btn more", () => {
      full.hidden = !full.hidden;
      shortEl.hidden = !full.hidden;
      moreBtn.textContent = full.hidden ? "More" : "Less";
    });
    return el("div", { className: "explain has-more" }, [shortEl, full, moreBtn]);
  }

  /** One row per distinct ref across the concept and its questions; refs that don't resolve are skipped. */
  function sourcesFor(c, guide) {
    const seen = new Set();
    const rows = [];
    const refs = [...c.refs, ...c.recallQuestions.flatMap((q) => q.refs)];
    for (const ref of refs) {
      const key = [ref.sourceId, ref.version, ref.page, ref.start, ref.end].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      const excerpt = FA.studyGuide.resolveRef(ref, guide.sources);
      if (excerpt == null) continue;
      const name = (guide.sourceNames && guide.sourceNames[ref.sourceId]) || "Your file";
      rows.push(el("li", {}, [el("span", { className: "source-file", text: name }), el("span", { className: "quote", text: quoteOf(excerpt) })]));
    }
    if (!rows.length) return null;
    return el("div", { className: "sources-box" }, [el("h4", { text: "Sources" }), el("ul", { className: "sources" }, rows)]);
  }

  function conceptCard(c, i, guide) {
    const example = el("p", { className: "example", text: c.workedExample });
    example.hidden = true;
    return el("section", { className: "card concept", id: `concept-${i}` }, [
      el("h3", { className: "concept-title", text: c.title }),
      tryFirst(c),
      explanation(c),
      el("div", { className: "row" }, [toggle("Example", "Hide example", "btn chip-btn example-btn", example)]),
      example,
      sourcesFor(c, guide),
    ]);
  }

  function prefersLessMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  /**
   * The reader for one saved guide. handlers: {onBack, onDelete}.
   * DOM ids come from the concept's position, never from model text.
   */
  site.renderGuide = function renderGuide(guide, handlers = {}) {
    const r = guide.result;
    const metaParts = [guide.course, savedDate(guide.createdAt)].filter(Boolean);

    const objectives = el("ul", { className: "objectives" }, r.objectives.map((o) => el("li", { text: o })));
    const cards = r.concepts.map((c, i) => conceptCard(c, i, guide));
    const chips = el(
      "nav",
      { className: "concept-chips", attrs: { "aria-label": "Jump to a concept" } },
      r.concepts.map((c, i) =>
        button(c.title, "chip concept-chip", () => {
          if (cards[i].scrollIntoView) cards[i].scrollIntoView({ behavior: prefersLessMotion() ? "auto" : "smooth", block: "start" });
        })
      )
    );

    const gaps = r.coverageGaps.length ? el("p", { className: "card gaps", text: "Your files didn't cover: " + r.coverageGaps.join(", ") }) : null;

    const footer = el("div", { className: "row guide-actions" }, [
      button("Print / Save as PDF", "btn primary", () => window.print(), "print-guide"),
      button("Delete guide", "btn ghost", () => handlers.onDelete && handlers.onDelete(guide), "delete-guide"),
      button("Back", "btn ghost", () => handlers.onBack && handlers.onBack(), "guide-back"),
    ]);

    return el("article", { id: "guide", className: "guide" }, [
      el("h1", { className: "guide-title", text: r.title }),
      el("p", { className: "guide-meta muted", text: metaParts.join(" · ") }),
      el("section", { className: "card learn" }, [el("h2", { text: "What you'll learn" }), objectives]),
      chips,
      ...cards,
      gaps,
      footer,
    ]);
  };
})();
