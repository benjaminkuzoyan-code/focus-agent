/**
 * lib/study-intent.js - Is a typed work-chat message a clear request for a practice test or a quiz?
 *
 * Why it exists: on 2026-12-13 a student typed "can you make me a practice test on
 * everything based from unit 4?" and it went to plain chat, which stalled, while the real
 * graded practice-test tool sat behind a chip. This module decides, with no dependencies
 * and no I/O, whether a typed message is a clear request for that tool (or for "quiz me"
 * mode, which the chip row also hid). It returns null whenever it is unsure (questions,
 * negations, non-strings) so the caller falls back to plain chat.
 *
 * detect(text) -> { kind: "test", topic } | { kind: "quiz" } | null
 *   A practice-test request wins over a quiz request in the same message.
 * hasFileText(files) -> true when at least one file has non-blank text
 */
(() => {
  const FA = (globalThis.FA = globalThis.FA || {});

  const MAX_INPUT = 500; // cut before matching so a huge paste cannot slow the regexes
  const MAX_TOPIC = 120;

  // Clause breaks: the first matching clause wins, so "i don't get gases, make me a test" works.
  const CLAUSE_SPLIT = /[,.!?;:\n]+/;
  // A clause that starts like a question is asking ABOUT tests, not requesting one.
  const QUESTION_START = /^(?:what|whats|when|where|why|how|who|which|did|does|is|are|was|were)\b/;
  // Any negation makes the clause unsafe to act on.
  const NEGATION = /\b(?:not|never|no need|don't|dont|didn't|didnt|won't|wont|stop)\b/;

  // "practice test", "mock exam", "sample tests"
  const TEST_NOUN = "(?:practice|mock|sample) (?:test|exam)s?\\b";
  const PREPOSITIONS = "on|about|over|covering|for|from|of";
  // Verbs that clearly mean "produce one for me". Plain have/get/do/take are left out on purpose.
  const REQUEST_PHRASES =
    "make|build|create|generate|give|write|put together|whip up|set up|start|i want|i need|i'd like|id like|" +
    "can i get|could i get|can i have|could i have|let's do|lets do|let me do|let me take|can i take|could i take|can we do";
  // Words allowed between the request phrase and the noun: "make me a quick 20-question practice test".
  const FILLER_WORDS =
    "me|us|a|an|another|the|one|some|my|new|quick|short|long|full|full-length|length|real|big|little|timed|final|" +
    "good|hard|harder|easy|unit|chapter|question|questions|any|number|\\d+(?:-questions?)?";

  // (a) the whole clause is just the noun: "practice test on gases", "a mock exam please"
  const BARE_REQUEST = new RegExp(
    "^(?:(?:a|an|another|new) ){0,2}" + TEST_NOUN + "(?: (?:" + PREPOSITIONS + ") .+)?(?: please)?$"
  );
  // (b) a request phrase, up to four filler words, then the noun, anywhere in the clause
  const PHRASED_REQUEST = new RegExp("\\b(?:" + REQUEST_PHRASES + ")(?: (?:" + FILLER_WORDS + ")){0,4} " + TEST_NOUN);
  const TEST_NOUN_AT = new RegExp(TEST_NOUN);

  // "quiz me", "drill us" as whole words ("quizzing" does not count)
  const QUIZ_REQUEST = /\b(?:quiz|drill) (?:me|us)\b/;

  // Topic cleanup
  const TOPIC_PREPOSITION = new RegExp("^(?:" + PREPOSITIONS + ")\\s+");
  const LEADING_EVERYTHING = /^(?:everything|all of|all|the whole)\b\s*/;
  const LEADING_BASED_ON = /^(?:(?:that's|that is)\s+)?(?:based\s+)?(?:on|from|off|in)\s+/;
  const LEADING_PREPOSITION = /^(?:on|from|in|of)\s+/;
  const TRAILING_FILLER = /\s*\b(?:please|pls|right now|now|for me|real quick|thanks)$/;
  // What is left is not a real topic: a pronoun, a time, or "my final".
  const NON_TOPIC = new RegExp(
    "^(?:it|this|that|these|everything|my notes|my files|the files|today|tonight|tomorrow|" +
      "(?:mon|tues|wednes|thurs|fri|satur|sun)day|this week|next week|my final|the final|my test|the test|my exam|the exam)$"
  );

  function clausesOf(text) {
    const lowered = text.slice(0, MAX_INPUT).toLowerCase().replace(/[‘’]/g, "'");
    return lowered
      .split(CLAUSE_SPLIT)
      .map((c) => c.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  function isRequestableClause(clause) {
    if (QUESTION_START.test(clause)) return false;
    if (NEGATION.test(clause)) return false;
    return true;
  }

  function matchesTestRequest(clause) {
    return BARE_REQUEST.test(clause) || PHRASED_REQUEST.test(clause);
  }

  /** The subject after the noun ("on unit 4" -> "unit 4"), or "" when there is none. */
  function topicAfterNoun(clause) {
    const noun = TEST_NOUN_AT.exec(clause);
    if (!noun) return "";
    let rest = clause.slice(noun.index + noun[0].length).trim();
    if (!TOPIC_PREPOSITION.test(rest)) return "";
    rest = rest.replace(TOPIC_PREPOSITION, "");
    rest = rest.replace(LEADING_EVERYTHING, "");
    rest = rest.replace(LEADING_BASED_ON, "");
    rest = rest.replace(LEADING_PREPOSITION, "");
    for (let i = 0; i < 3; i += 1) rest = rest.replace(TRAILING_FILLER, "").trim();
    if (!rest || NON_TOPIC.test(rest)) return "";
    return rest.slice(0, MAX_TOPIC);
  }

  function detect(text) {
    if (typeof text !== "string") return null;
    const clauses = clausesOf(text);
    for (const clause of clauses) {
      if (!isRequestableClause(clause)) continue;
      if (matchesTestRequest(clause)) return { kind: "test", topic: topicAfterNoun(clause) };
    }
    // Quiz is checked only after every clause failed the test rules, so test intent wins.
    for (const clause of clauses) {
      if (!isRequestableClause(clause)) continue;
      if (QUIZ_REQUEST.test(clause)) return { kind: "quiz" };
    }
    return null;
  }

  /** The server's practice test needs source text; true only when some file has any. */
  function hasFileText(files) {
    if (!Array.isArray(files)) return false;
    return files.some((f) => typeof f?.text === "string" && f.text.trim().length > 0);
  }

  FA.studyIntent = { detect, hasFileText };
  if (typeof module !== "undefined" && module.exports) module.exports = FA.studyIntent;
})();
