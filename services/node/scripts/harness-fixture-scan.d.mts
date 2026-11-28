export type FixturePattern = {
  readonly kind: string;
  readonly pattern: RegExp;
  readonly placeholder: string;
};

export type FixtureFinding = {
  readonly file: string;
  readonly kind: string;
  readonly line: number;
};

export const PROMPT_MARKER: string;
export const NEUTRAL_HOSTNAME: string;
export const FIXTURE_PATTERNS: readonly FixturePattern[];
export const VENDOR_CATALOG_KEYS: readonly string[];

export function holdsVendorCatalog(
  record: Readonly<Record<string, unknown>>,
): boolean;

export function namePattern(name: string): RegExp;

export function findingKinds(
  text: string,
  names?: readonly string[],
): readonly string[];

export function scanFixtureText(
  file: string,
  text: string,
  names?: readonly string[],
): readonly FixtureFinding[];

export function fixtureFiles(directory: string): readonly string[];

export function scanFixtures(
  directory: string,
  names?: readonly string[],
): readonly FixtureFinding[];

export function describeFindings(
  findings: readonly FixtureFinding[],
  root: string,
): string;
