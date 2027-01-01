import { NONE_TOOL, type TestPrompt } from "./prompts.js";

/**
 * Generic messages that should not trigger a tool on a typical MCP server.
 * Opt-in (`--negatives`): a server with, say, a dictionary or chat tool could legitimately
 * answer some of these, and hand-written negatives near your own domain are a harder test.
 */
const GENERIC: readonly string[] = [
  "Thanks, that's everything I needed!",
  "Hi there! How are you doing today?",
  "What does the word 'ubiquitous' mean?",
  "Can you explain in one sentence why the sky looks blue?",
  "Give me three synonyms for 'happy'.",
  "What is 12 plus 30?",
  "Write a two-line poem about autumn.",
  "Is a tomato a fruit or a vegetable?",
  "Which is usually longer, a kilometre or a mile?",
  "How do you say 'good morning' in Spanish?",
  "Sorry, ignore me, I was just thinking out loud.",
  "What kinds of things can you help me with?",
];

export const MAX_NEGATIVES = GENERIC.length;

/** The first `n` built-in negatives. All go in the test split: they measure, they never steer a rewrite. */
export function builtinNegatives(n: number): TestPrompt[] {
  return GENERIC.slice(0, n).map((text, i) => ({ id: `${NONE_TOOL}#builtin-${i}`, text, expected: NONE_TOOL, kind: "direct", split: "test" }));
}
