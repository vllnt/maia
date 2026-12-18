/**
 * Whether a path names a test file, as the source organization contract
 * names one: `x.test.ts`, `x.integration.test.ts` or `x.spec.ts` beside
 * the file it verifies. A scan of the source tree reads every other `.ts`
 * file as source.
 */
export const isTestFile = (path: string): boolean =>
  /\.(?:test|spec)\.ts$/u.test(path);
