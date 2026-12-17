/**
 * scripts/test-coach-cache.js - Tests for the in-memory cache that stops the
 * panel from paying for the same hosted coach pick/autopsy answer over and
 * over (lib/ai.js cachedBridgeCall), and that chat stays uncached.
 * Plain node, no dependencies.
 * Run: node scripts/test-coach-cache.js
 *
 * Counts real fetches per bridge method with a stubbed fetch. The cache clock
 * is FA.coachCacheNow (not Date.now), so moving time never shifts the
 * hoursLeft that goes into the pick payload.
 */
const path = require("path");

globalThis.FA = {};
// ClaudeCoach reads its bridge settings from chrome.storage and posts with fetch.
globalThis.chrome = {
  storage: {
    local: {
      get: async () => ({ settings: { bridgeUrl: "https://coach.example.test", bridgeToken: "test-code" } }),
    },
  },
};

const calls = { pick: 0, autopsy: 0, chat: 0 };
let failNext = false;
globalThis.fetch = async (_url, init) => {
  const { method, payload } = JSON.parse(init.body);
  calls[method] = (calls[method] || 0) + 1;
  if (failNext) {
    failNext = false;
    return { json: async () => ({ ok: false, error: "stub failure" }) };
  }
  if (method === "pick") {
    // Last id on purpose: MockCoach picks ranked[0], so the two are distinguishable.
    const last = payload.assignments[payload.assignments.length - 1];
    return { json: async () => ({ ok: true, result: { id: last.id, reason: `bridge pick #${calls.pick}` } }) };
  }
  if (method === "autopsy") {
    return { json: async () => ({ ok: true, result: { insights: [`bridge insight #${calls.autopsy}`] } }) };
  }
  return { json: async () => ({ ok: true, result: { reply: "ok" } }) };
};
for (const file of [["adapters", "schema.js"], ["lib", "priority.js"], ["lib", "snapshot.js"], ["lib", "ai.js"]]) {
  require(path.join(__dirname, "..", ...file));
}

// The cache's own clock. Date.now stays real on purpose.
let clock = 1_800_000_000_000;
FA.coachCacheNow = () => clock;
const advance = (ms) => { clock += ms; };
const MIN = 60 * 1000;
const SEC = 1000;
const HOUR = 60 * MIN;

/* ---------------------------- fixtures ---------------------------- */

function makeList(tag, n) {
  const items = [];
  for (let i = 0; i < n; i++) {
    items.push({
      id: `${tag}${i}`,
      title: `Task ${tag}${i}`,
      course: "Precalculus",
      type: "homework",
      estMin: 30,
      points: 10,
      dueDate: new Date(Date.now() + (i + 2) * 24 * HOUR).toISOString(),
    });
  }
  return items;
}

function makeSessions(n) {
  const sessions = [];
  for (let i = 0; i < n; i++) {
    sessions.push({
      course: "Precalculus",
      startedAt: 1_799_000_000_000 + i * HOUR,
      endedAt: 1_799_000_000_000 + i * HOUR + 25 * MIN,
      plannedMin: 25,
      actualMin: 25,
      distractions: 0,
    });
  }
  return sessions;
}

/* ----------------------------- harness ---------------------------- */

const results = [];
let failed = 0;
const check = (name, ok, extra = "") => {
  if (!ok) failed += 1;
  results.push(`${ok ? "✓" : "✗"} ${name}${extra ? " — " + extra : ""}`);
};
// A thrown error becomes one ✗ line, so RED output stays readable.
async function runCase(name, fn) {
  try {
    await fn();
  } catch (e) {
    failed += 1;
    results.push(`✗ ${name} — threw: ${e.message}`);
  }
}

// Runs fn and returns how many fetches of `method` it caused, plus its result.
async function counted(method, fn) {
  const before = calls[method];
  const value = await fn();
  return { added: calls[method] - before, value };
}

(async () => {
  const coach = new FA.ClaudeCoach();

  await runCase("1", async () => {
    const list = makeList("A", 4);
    const before = calls.pick;
    const out = [];
    for (let i = 0; i < 5; i++) out.push(await coach.pick(list));
    check("1: five identical picks make one fetch", calls.pick - before === 1, `fetches: ${calls.pick - before}`);
    const sameId = out.every((r) => r.assignment.id === out[0].assignment.id);
    const sameReason = out.every((r) => r.reason === out[0].reason);
    check("1: all five get the same assignment", sameId);
    check("1: all five get the same reason", sameReason, out.map((r) => r.reason).join(" | "));
  });

  await runCase("2", async () => {
    const list = makeList("B", 4);
    const { added, value } = await counted("pick", () => Promise.all([coach.pick(list), coach.pick(list)]));
    check("2: two simultaneous identical picks make one fetch", added === 1, `fetches: ${added}`);
    check("2: both get the same reason", value[0].reason === value[1].reason);
  });

  await runCase("3", async () => {
    const list = makeList("C", 4);
    let step = await counted("pick", () => coach.pick(list));
    check("3: first pick fetches", step.added === 1);
    step = await counted("pick", () => coach.pick(list.slice(0, -1)));
    check("3: a list with an item gone fetches again", step.added === 1, `fetches: ${step.added}`);
    const moved = list.map((a, i) => (i === 0 ? { ...a, dueDate: new Date(Date.parse(a.dueDate) + 3 * HOUR).toISOString() } : a));
    step = await counted("pick", () => coach.pick(moved));
    check("3: an item due 3 hours later fetches again", step.added === 1, `fetches: ${step.added}`);
    step = await counted("pick", () => coach.pick(list));
    check("3: going back to the original list is still cached", step.added === 0, `fetches: ${step.added}`);
  });

  await runCase("4", async () => {
    const list = makeList("D", 4);
    let step = await counted("pick", () => coach.pick(list));
    check("4: first pick fetches", step.added === 1);
    advance(9 * MIN + 59 * SEC);
    step = await counted("pick", () => coach.pick(list));
    check("4: still cached at 9m59s", step.added === 0, `fetches: ${step.added}`);
    advance(2 * SEC);
    step = await counted("pick", () => coach.pick(list));
    check("4: refetches after 10 minutes", step.added === 1, `fetches: ${step.added}`);
  });

  await runCase("5", async () => {
    const list = makeList("E", 4);
    const mock = await new FA.MockCoach().pick(list);
    failNext = true;
    let step = await counted("pick", () => coach.pick(list));
    check("5: failing call still hits the bridge once", step.added === 1);
    check("5: failure falls back to the rules pick", step.value.assignment.id === list[0].id && step.value.reason === mock.reason, step.value.reason);
    step = await counted("pick", () => coach.pick(list));
    check("5: failure was not cached, next call tries again", step.added === 1, `fetches: ${step.added}`);
    check("5: the retry returns a bridge reason", /^bridge pick #/.test(step.value.reason), step.value.reason);
    step = await counted("pick", () => coach.pick(list));
    check("5: the good answer is cached", step.added === 0, `fetches: ${step.added}`);
  });

  await runCase("6", async () => {
    const sessions = makeSessions(4);
    let step = await counted("autopsy", () => coach.autopsy(sessions, []));
    check("6: first autopsy fetches", step.added === 1);
    const first = step.value;
    step = await counted("autopsy", () => coach.autopsy(sessions, []));
    check("6: same sessions make no new fetch", step.added === 0, `fetches: ${step.added}`);
    check("6: same insights come back", JSON.stringify(step.value) === JSON.stringify(first));
    step = await counted("autopsy", () => coach.autopsy(makeSessions(5), []));
    check("6: one more session fetches again", step.added === 1, `fetches: ${step.added}`);
    advance(59 * MIN);
    step = await counted("autopsy", () => coach.autopsy(sessions, []));
    check("6: still cached at 59 minutes", step.added === 0, `fetches: ${step.added}`);
    advance(2 * MIN);
    step = await counted("autopsy", () => coach.autopsy(sessions, []));
    check("6: refetches after 60 minutes", step.added === 1, `fetches: ${step.added}`);
  });

  await runCase("7", async () => {
    const msgs = [{ role: "user", text: "hi" }];
    const { added } = await counted("chat", async () => {
      await coach.chat(msgs, {});
      await coach.chat(msgs, {});
    });
    check("7: two identical chats make two fetches", added === 2, `fetches: ${added}`);
  });

  await runCase("8", async () => {
    const tags = ["G0", "G1", "G2", "G3", "G4"];
    const lists = tags.map((t) => makeList(t, 3));
    const before = calls.pick;
    for (const l of lists) await coach.pick(l);
    check("8: five new lists make five fetches", calls.pick - before === 5, `fetches: ${calls.pick - before}`);
    let step = await counted("pick", () => coach.pick(lists[4]));
    check("8: the newest list is still cached", step.added === 0, `fetches: ${step.added}`);
    step = await counted("pick", () => coach.pick(lists[0]));
    check("8: the oldest list was evicted (max 4 entries)", step.added === 1, `fetches: ${step.added}`);
  });

  console.log(results.join("\n"));
  console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
  process.exit(failed ? 1 : 0);
})();
