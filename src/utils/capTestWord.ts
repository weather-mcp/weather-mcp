// CAP `status` -> the word that says a message is not a real alert (pure; no I/O, no imports).
//
// CAP 1.2 has five statuses: Actual, Exercise, System, Test and Draft. Only the four exact words
// below say "not real". Anything else (Actual, absent, blank, another case, damaged text, a list)
// gives undefined, so an unreadable status can never make a real warning look like a test.

/** The four CAP statuses of a message that is not a real alert, in the order in which they are named. */
export const CAP_TEST_WORDS = ['Test', 'Exercise', 'System', 'Draft'] as const;

export type CapTestWord = (typeof CAP_TEST_WORDS)[number];

/** The status itself when it is exactly one of the four words, else undefined. */
export function capTestWord(status: unknown): CapTestWord | undefined {
  return CAP_TEST_WORDS.find((word) => word === status);
}
