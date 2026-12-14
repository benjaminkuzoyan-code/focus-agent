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

  /** The reader for one saved guide. handlers: {onBack}. */
  site.renderGuide = function renderGuide(guide, handlers = {}) {
    const r = guide.result;
    const metaParts = [guide.course, savedDate(guide.createdAt)].filter(Boolean);

    const objectives = el("ul", { className: "objectives" }, r.objectives.map((o) => el("li", { text: o })));

    const cards = r.concepts.map((c, i) =>
      el("section", { className: "card concept", id: `concept-${i}` }, [
        el("h3", { className: "concept-title", text: c.title }),
        el("p", { className: "explanation", text: c.explanation }),
      ])
    );

    const footer = el("div", { className: "guide-actions" }, [
      button("Back", "btn ghost", () => handlers.onBack && handlers.onBack(), "guide-back"),
    ]);

    return el("article", { id: "guide", className: "guide" }, [
      el("h1", { className: "guide-title", text: r.title }),
      el("p", { className: "guide-meta muted", text: metaParts.join(" · ") }),
      el("section", { className: "card learn" }, [el("h2", { text: "What you'll learn" }), objectives]),
      ...cards,
      footer,
    ]);
  };
})();
