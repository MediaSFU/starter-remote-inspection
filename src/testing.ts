/** A stand-in for tests: only the parts the test uses, typed as the real thing. */
export const fake = <T>(parts: object): T => parts as T;
