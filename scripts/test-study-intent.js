/**
 * scripts/test-study-intent.js - Tests for lib/study-intent.js (the detector that spots a
 * typed "make me a practice test" / "quiz me" request in the work chat) and for the panel
 * routing that opens the real study tool instead of plain chat. Plain node, no dependencies.
 *
 * Run all:          node scripts/test-study-intent.js
 * Run one group:    node scripts/test-study-intent.js "test intent"   (or: "test route",
 *                   "test wiring")
 *   Any argument filters cases whose name starts with it.
 *
 * "test ..." cases cover the practice-test request: the detector, the sendWork routing
 * (panel.js functions sliced out and run in a node vm with recording stubs) and the wiring.
 * "quiz ..." cases cover typed "quiz me" / "drill me", which turns quiz mode on.
 * "chips" cases are static checks that practice test + quiz me show on every assignment.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");
const GROUP = process.argv[2] || "";

// lib/study-intent.js is the thing under test: a missing file is a failing case, not a crash.
let studyIntent = null;
let loadError = "";
try {
  studyIntent = require(path.join(ROOT, "lib", "study-intent.js"));
} catch (e) {
  loadError = e.message;
}

/* ----------------------------- harness ---------------------------- */

const results = [];
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  results.push(`${ok ? "✓" : "✗"} ${name}${!ok && detail ? " — " + detail : ""}`);
};
const cases = [];
const defineCase = (name, fn) => cases.push({ name, fn });
const readSrc = (...p) => fs.readFileSync(path.join(ROOT, ...p), "utf8");
const show = (v) => JSON.stringify(v);

/** Source of one top-level function: opening line to the first "}" at column 0. */
function sliceFn(src, opening) {
  const at = src.indexOf(opening);
  if (at < 0) throw new Error("marker not found: " + opening);
  const end = src.indexOf("\n}\n", at);
  return src.slice(at, end < 0 ? src.length : end + 3);
}

const TRACE =
  "hey coach, i have my final on thursday, can you make me a practice test on everything based from unit 4?";
const FILE_TEXT = "Unit 4 gases. ".repeat(180); // about 2,500 chars, like the trace's attached file

/* --------------------- detector (test intent) --------------------- */

defineCase("test intent module loads", () => {
  check("lib/study-intent.js loads and exposes detect + hasFileText", !loadError && typeof studyIntent?.detect === "function" && typeof studyIntent?.hasFileText === "function", loadError);
});

defineCase("test intent positives", () => {
  const positives = [
    ["make me a practice test", ""],
    [TRACE, "unit 4"],
    ["just build the practice test right now", ""],
    ["practice test on gases", "gases"],
    ["give me a practice exam", ""],
    ["mock test", ""],
    ["Can you make me a practice test about stoichiometry please", "stoichiometry"],
    ["write me a practice test for my final", ""],
    ["i don't get gases, can you make me a practice test", ""],
  ];
  for (const [text, topic] of positives) {
    const got = studyIntent?.detect?.(text);
    check(`detect ${show(text)} -> test, topic ${show(topic)}`, got?.kind === "test" && got.topic === topic, `got ${show(got)}`);
  }
});

defineCase("test intent negatives", () => {
  const negatives = [
    "when is my test",
    "what's on the practice test?",
    "did I do well on the test",
    "how many questions are on the final",
    "I have a test tomorrow",
    "I have a practice test tomorrow",
    "I want to do well on the practice test",
    "don't make me a practice test yet",
    "don’t make me a practice test yet",
    "how do I make a practice test",
  ];
  for (const text of negatives) {
    const got = studyIntent?.detect?.(text);
    check(`detect ${show(text)} -> null`, studyIntent?.detect && got === null, `got ${show(got)}`);
  }
  for (const bad of ["", null, undefined, 123]) {
    check(`detect ${show(bad)} -> null (fails closed)`, studyIntent?.detect && studyIntent.detect(bad) === null);
  }
});

defineCase("test intent topic cap and speed", () => {
  const long = studyIntent?.detect?.("make me a practice test on " + "x".repeat(400));
  check("topic capped at 120 characters", long?.kind === "test" && long.topic.length === 120, `got length ${long?.topic?.length}`);
  const started = Date.now();
  const adversarial = studyIntent?.detect?.("make me a ".repeat(500));
  const ms = Date.now() - started;
  check("5000-char adversarial string returns null in under 50 ms", studyIntent?.detect && adversarial === null && ms < 50, `${ms} ms, got ${show(adversarial)}`);
});

defineCase("test intent hasFileText", () => {
  const h = studyIntent?.hasFileText;
  check("[] -> false", h && h([]) === false);
  check("null -> false", h && h(null) === false);
  check("[{}] -> false", h && h([{}]) === false);
  check("[{ text: '   ' }] -> false", h && h([{ text: "   " }]) === false);
  check("[{ text: 'Unit 4 gases' }] -> true", h && h([{ text: "Unit 4 gases" }]) === true);
});

/* -------------------- routing (sendWork in a vm) ------------------- */

/**
 * Run sendWork + routeTypedStudyRequest from the real panel.js against stubs that record
 * calls. Pass sendArg to simulate a chip (sendWork("text")); leave it undefined for typed input.
 */
async function runSend({ typed, sendArg, files, tests = [], quiz = false, withModule = true }) {
  const panel = readSrc("sidepanel", "panel.js");
  const source = sliceFn(panel, "async function routeTypedStudyRequest(") + "\n" + sliceFn(panel, "async function sendWork(");
  const calls = { chat: [], build: [], show: [], coachMsgs: [] };
  const inputs = { "work-input": { value: typed ?? "" } };
  const fakeEl = () => ({ value: "", remove() {}, appendChild() {}, scrollTop: 0, scrollHeight: 0 });
  const sandbox = {
    current: { assignment: { id: "a1", title: "Chem homework", type: "homework" }, steps: [], thread: [], files: [], tests, quiz, awaitingDraft: false },
    settings: {},
    ranked: [],
    $: (id) => inputs[id] || (inputs[id] = fakeEl()),
    renderThread() {},
    saveThread: async () => {},
    showWorkTyping() {},
    runPrecheck: async () => {},
    filesForBrain: async () => files,
    showPracticeTest: async () => { calls.show.push(true); },
    buildPracticeTest: async (opts) => { calls.build.push(opts); },
    pushCoach: async (text) => { calls.coachMsgs.push(text); },
    readOpenDoc: async () => ({ doc: null, note: "" }),
    docTarget: async () => ({}),
    devAllowed: () => false,
    chatBrain: async () => ({}),
    applyDocOpsFromReply: async (reply) => reply,
    offerGoogleFiles() {},
    console,
    Date,
    FA: {
      studyIntent: withModule ? studyIntent : undefined,
      coach: { chat: async (_thread, context) => { calls.chat.push(context); return { reply: "ok" }; } },
      store: { getSessions: async () => [], getActiveSession: async () => null },
      computeStreak: () => 0,
      google: { isConnected: async () => false },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  await vm.runInContext("sendWork", sandbox)(sendArg);
  return { calls, current: sandbox.current };
}

defineCase("test route trace message opens the practice test", async () => {
  const r = await runSend({ typed: TRACE, files: [{ title: "Unit 4", text: FILE_TEXT }] });
  check("buildPracticeTest called once with topic 'unit 4'", r.calls.build.length === 1 && r.calls.build[0].topic === "unit 4", show(r.calls.build));
  check("plain chat not called", r.calls.chat.length === 0);
  const user = r.current.thread.filter((m) => m.role === "user");
  check("typed text shows as the student's own message", user.length === 1 && user[0].text === TRACE, show(user));
});

defineCase("test route no file text goes to plain chat", async () => {
  const r = await runSend({ typed: TRACE, files: [] });
  check("chat called once", r.calls.chat.length === 1);
  check("no practice-test function called", r.calls.build.length === 0 && r.calls.show.length === 0);
});

defineCase("test route existing test is shown, not rebuilt", async () => {
  const r = await runSend({ typed: "make me a practice test", files: [{ title: "Unit 4", text: FILE_TEXT }], tests: [{ id: "t1", questions: [{}] }] });
  check("showPracticeTest called once", r.calls.show.length === 1);
  check("buildPracticeTest not called directly", r.calls.build.length === 0);
  check("plain chat not called", r.calls.chat.length === 0);
});

defineCase("test route questions about tests stay chat", async () => {
  const r = await runSend({ typed: "what's on the practice test?", files: [{ title: "Unit 4", text: FILE_TEXT }] });
  check("chat called", r.calls.chat.length === 1);
  check("no practice-test function called", r.calls.build.length === 0 && r.calls.show.length === 0);
});

defineCase("test route chip-sent text is never rerouted", async () => {
  const chip = 'I\'m stuck on this step: "Make a practice test on unit 4". What\'s the smallest next thing I can do?';
  const r = await runSend({ typed: "", sendArg: chip, files: [{ title: "Unit 4", text: FILE_TEXT }] });
  check("chat called", r.calls.chat.length === 1);
  check("no practice-test function called", r.calls.build.length === 0 && r.calls.show.length === 0);
});

defineCase("test route missing module fails closed", async () => {
  const r = await runSend({ typed: TRACE, files: [{ title: "Unit 4", text: FILE_TEXT }], withModule: false });
  check("chat called", r.calls.chat.length === 1);
  check("no practice-test function called", r.calls.build.length === 0 && r.calls.show.length === 0);
});

/* ------------------------- quiz intent + route ---------------------- */

defineCase("quiz intent positives", () => {
  const positives = ["quiz me on gases", "drill me on precalc assignment 33", "can you quiz me", "hey coach, quiz me on unit 4"];
  for (const text of positives) {
    const got = studyIntent?.detect?.(text);
    check(`detect ${show(text)} -> quiz`, got?.kind === "quiz", `got ${show(got)}`);
  }
});

defineCase("quiz intent negatives and precedence", () => {
  for (const text of ["what did you quiz me on?", "don't quiz me yet", "stop quizzing me", "test me on gases"]) {
    const got = studyIntent?.detect?.(text);
    check(`detect ${show(text)} -> null`, studyIntent?.detect && got === null, `got ${show(got)}`);
  }
  const both = studyIntent?.detect?.("make me a practice test and quiz me");
  check("practice-test intent wins over quiz", both?.kind === "test", `got ${show(both)}`);
});

defineCase("quiz route typed quiz me turns quiz mode on", async () => {
  const r = await runSend({ typed: "quiz me on gases", files: [{ title: "Unit 4", text: FILE_TEXT }], quiz: false });
  check("current.quiz becomes true", r.current.quiz === true);
  check("chat called once with context.quiz true", r.calls.chat.length === 1 && r.calls.chat[0].quiz === true);
  const user = r.current.thread.filter((m) => m.role === "user");
  check("thread user message is exactly the typed text", user.length === 1 && user[0].text === "quiz me on gases", show(user));
  check("no practice-test function called", r.calls.build.length === 0 && r.calls.show.length === 0);
});

defineCase("quiz route typed quiz me never toggles it off", async () => {
  const r = await runSend({ typed: "quiz me on gases", files: [], quiz: true });
  check("current.quiz stays true", r.current.quiz === true);
  check("chat called once with context.quiz true", r.calls.chat.length === 1 && r.calls.chat[0].quiz === true);
});

defineCase("quiz route needs no file text", async () => {
  const r = await runSend({ typed: "quiz me on gases", files: [], quiz: false });
  check("quiz mode on without files", r.current.quiz === true);
  check("chat called once", r.calls.chat.length === 1);
});

defineCase("quiz route chip-sent text is not consulted", async () => {
  const r = await runSend({ typed: "", sendArg: "Quiz me on what's in my files. One question at a time.", files: [{ title: "Unit 4", text: FILE_TEXT }], quiz: false });
  check("current.quiz left as the chip set it", r.current.quiz === false);
  check("chat called once", r.calls.chat.length === 1);
});

/* ------------------------------ wiring ----------------------------- */

defineCase("test wiring", () => {
  const pkg = JSON.parse(readSrc("package.json"));
  check("package.json test script runs scripts/test-study-intent.js", String(pkg.scripts?.test).includes("node scripts/test-study-intent.js"));
  const html = readSrc("sidepanel", "panel.html");
  const at = html.indexOf("../lib/study-intent.js");
  const panelAt = html.indexOf('src="panel.js"');
  check("panel.html loads ../lib/study-intent.js before panel.js", at > -1 && panelAt > at);
});

/* ------------------------------- chips ----------------------------- */

/** The class list of the work-chip button with this data-cmd, as an array ([] when missing). */
function chipClasses(html, cmd) {
  const m = html.match(new RegExp('<button class="([^"]*)" data-cmd="' + cmd + '"'));
  return m ? m[1].split(/\s+/) : [];
}

defineCase("chips markup", () => {
  const html = readSrc("sidepanel", "panel.html");
  const quiz = chipClasses(html, "quiz");
  check("quiz me chip is not secondary or study", quiz.length > 0 && !quiz.includes("secondary") && !quiz.includes("study"), show(quiz));
  check("quiz me chip has quiz-chip", quiz.includes("quiz-chip"), show(quiz));
  check("quiz me chip sits before the more button", html.indexOf('data-cmd="quiz"') > -1 && html.indexOf('data-cmd="quiz"') < html.indexOf('data-cmd="more"'));
  const test = chipClasses(html, "test");
  check("practice test chip is not secondary and keeps test-chip", test.length > 0 && !test.includes("secondary") && test.includes("test-chip"), show(test));
  for (const cmd of ["flashcards", "studyplan"]) {
    const cls = chipClasses(html, cmd);
    check(`${cmd} chip keeps secondary + study`, cls.includes("secondary") && cls.includes("study"), show(cls));
  }
});

defineCase("chips css and toggle", () => {
  const css = readSrc("sidepanel", "panel.css");
  const rules = css.split("}").map((r) => r.trim());
  check("no rule hides test-chip when the body is not studying", !rules.some((r) => r.includes(":not(.studying)") && r.includes("test-chip")));
  check("body:not(.studying) .study hiding rule is still present", css.includes("body:not(.studying) .study { display: none !important; }"));
  const purple = rules.find((r) => r.includes("body.studying") && r.includes(".test-chip") && r.includes(".quiz-chip")) || "";
  check("body.studying rule covers test-chip and quiz-chip with the purple styling", purple.includes("rgba(192, 132, 252, 0.45)") && purple.includes("#d8b4fe"), purple);
  const panel = readSrc("sidepanel", "panel.js");
  check("panel.js still toggles body.studying only for type test", /classList\.toggle\("studying",[^)]*type === "test"\)/.test(panel));
});

/* ----------------------------- runner ----------------------------- */

(async () => {
  const run = cases.filter((c) => c.name.startsWith(GROUP));
  for (const c of run) {
    try {
      await c.fn();
    } catch (e) {
      failed += 1;
      results.push(`✗ ${c.name} — threw: ${e.message}`);
    }
  }
  console.log(results.join("\n"));
  console.log(`\n${run.length} case group(s) run${GROUP ? ` (filter: ${GROUP})` : ""}`);
  console.log(failed ? `${failed} FAILED` : "ALL PASSED");
  process.exit(failed ? 1 : 0);
})();
