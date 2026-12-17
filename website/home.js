/**
 * website/home.js - The Home tab: a greeting and the top 3 things due,
 * each with "Study this". Read-only: it ranks the cached list the sidebar
 * saved (rules only, no paid call, no portal fetch).
 */
(() => {
  const FA = globalThis.FA;
  const site = (FA.site = FA.site || {});

  const STALE_MS = 12 * 60 * 60 * 1000;
  const TOP = 3;
  const DAY_MS = 24 * 60 * 60 * 1000;

  const startOfDay = (ms) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };

  /** "Past due", "Due today", "Due tomorrow" or "Due Fri, Dec 18". */
  function dueLabel(iso, now) {
    const d = new Date(iso || "");
    if (!iso || Number.isNaN(d.getTime())) return "No due date";
    if (d.getTime() < now) return "Past due";
    const days = Math.round((startOfDay(d.getTime()) - startOfDay(now)) / DAY_MS);
    if (days === 0) return "Due today";
    if (days === 1) return "Due tomorrow";
    return "Due " + d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  }

  function when(ms) {
    return new Date(ms).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  function studyThis(a) {
    const b = site.button("Study this", "btn primary study-this", () => site.go("study", { assignmentId: a.id }));
    b.dataset.id = a.id;
    return b;
  }

  site.home = {
    render(root, ctx) {
      const { el } = site;
      const data = ctx.data;
      const now = ctx.now;
      const notes = [];
      if (!data.cache || !data.items.length) {
        notes.push("Nothing here yet. Open the sidebar on your school portal first.");
      } else {
        const fetchedAt = Number(data.cache.fetchedAt) || 0;
        if (now - fetchedAt > STALE_MS) notes.push(`This list is from ${when(fetchedAt)}. Open your school portal in the sidebar to update it.`);
        if (!data.ranked.length) notes.push("You're all caught up.");
      }

      const note = el("p", { id: "home-note", className: "note", text: notes.join(" ") });
      note.hidden = notes.length === 0;

      const top = data.ranked.slice(0, TOP).map((a) =>
        el("li", { className: "card due-item" }, [
          el("div", { className: "due-text" }, [
            el("div", { className: "due-title", text: a.title }),
            el("div", { className: "due-meta muted", text: [a.course, dueLabel(a.dueDate, now)].filter(Boolean).join(" · ") }),
          ]),
          studyThis(a),
        ])
      );

      const parts = [el("h1", { id: "home-greeting", className: "greeting", text: "Hey there" }), note];
      if (top.length) parts.push(el("h2", { className: "section-label", text: "Up next" }), el("ul", { className: "due-list" }, top));
      root.replaceChildren(...parts);
    },
  };
})();
