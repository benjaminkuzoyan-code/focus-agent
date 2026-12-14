/**
 * website/website.js - Boot and tab router for the website (#home, #study,
 * #coach). Loads the sidebar's cached data read-only, starts the coach
 * check, and re-renders when storage changes.
 *
 * Read-only on purpose: the only FA.store calls here are getters. The
 * website never writes assignmentMeta, settings or assignmentsCache (R2).
 */
(() => {
  const FA = globalThis.FA;
  const site = (FA.site = FA.site || {});
  const TABS = ["home", "study", "coach"];
  const $ = (id) => document.getElementById(id);

  site.data = { cache: null, meta: {}, sessions: [], items: [], ranked: [] };
  site.current = "home";
  site.opts = {};
  site.coachSettled = false;
  site.store = FA.studyGuide.createStore({ storage: chrome.storage.local, locks: navigator.locks, now: () => Date.now() });

  /**
   * Ask the coach server who it is. Study waits on coachReady before any
   * coach call and shows "Checking the coach…" until it settles (R6). A
   * newer check (settings changed) replaces an older one.
   */
  function startCoach() {
    site.coachSettled = false;
    const check = Promise.resolve()
      .then(() => FA.initCoach())
      .catch(() => "rules")
      .then((brain) => {
        if (site.coachReady === check) {
          site.coachSettled = true;
          renderTab("study", "coach");
        }
        return brain;
      });
    site.coachReady = check;
    return check;
  }
  // Study re-probes when a guide request finds the coach settings changed (review 2).
  site.recheckCoach = startCoach;

  async function loadData() {
    const [cache, meta, sessions] = await Promise.all([FA.store.getCachedAssignments(), FA.store.getMeta(), FA.store.getSessions()]);
    const items = cache && Array.isArray(cache.items) ? cache.items.filter((a) => a && a.id != null) : [];
    const safeMeta = meta && typeof meta === "object" ? meta : {};
    const safeSessions = Array.isArray(sessions) ? sessions : [];
    let ranked = [];
    try {
      ranked = FA.rankAssignments(items, safeMeta, safeSessions);
    } catch {
      ranked = []; // a malformed cache shows the empty state instead of breaking the page
    }
    site.data = { cache: cache || null, meta: safeMeta, sessions: safeSessions, items, ranked };
  }

  function renderTab(tab, reason, extra = {}) {
    if (tab !== site.current) return;
    const ctx = { ...extra, data: site.data, opts: site.opts, now: Date.now(), reason };
    if (tab === "home") site.home.render($("view-home"), ctx);
    else if (tab === "study") site.study.render($("view-study"), ctx);
  }

  const tabFromHash = () => {
    const t = String(location.hash || "").replace(/^#/, "");
    return TABS.includes(t) ? t : "home";
  };

  /** Show a tab and render it now. opts.assignmentId preselects Study. */
  site.go = function go(tab, opts = {}) {
    const next = TABS.includes(tab) ? tab : "home";
    site.current = next;
    site.opts = opts || {};
    for (const t of TABS) {
      const on = t === next;
      $("tab-" + t).classList.toggle("active", on);
      $("tab-" + t).setAttribute("aria-current", on ? "page" : "false");
      $("view-" + t).classList.toggle("active", on);
    }
    if (location.hash !== "#" + next) location.hash = next;
    renderTab(next, "nav");
  };

  for (const btn of document.querySelectorAll("[data-tab]")) {
    btn.addEventListener("click", () => site.go(btn.dataset.tab));
  }

  // Back/forward between tabs. go() sets the hash itself, so ignore the echo.
  window.addEventListener("hashchange", () => {
    const t = tabFromHash();
    if (t !== site.current) site.go(t);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) {
      startCoach();
      renderTab("study", "coach");
    }
    if (changes.assignmentsCache || changes.assignmentMeta || changes.sessions) {
      loadData()
        .then(() => renderTab(site.current, "data"))
        .catch((e) => console.warn("[Focus Agent] couldn't reload data", e));
    }
    // The index or any guide key: another tab may have deleted a guide a
    // notice still points at (review 4). Study hears about it even while
    // another tab is showing (round 2, item 5); the redraw waits for Study.
    const guideKeys = Object.keys(changes).filter((k) => k === "fa-guides-index" || k.startsWith("fa-guide:"));
    if (guideKeys.length) {
      const removed = guideKeys
        // Removed, or overwritten with null (a Delete's tombstone, round 3).
        .filter((k) => k.startsWith("fa-guide:") && changes[k].newValue == null)
        .map((k) => k.slice("fa-guide:".length));
      site.study.guidesChanged(removed);
      renderTab("study", "guides", { removed });
    }
  });

  startCoach();
  // Clear guide records a failed remove left behind (review 5). Cleanup
  // only: a failure here never stops the page.
  site.store.sweep().catch((e) => console.warn("[Focus Agent] couldn't tidy saved guides", e));
  site.ready = (async () => {
    try {
      await loadData();
    } catch (e) {
      console.warn("[Focus Agent] couldn't load data", e);
    }
    site.go(tabFromHash());
  })();
})();
