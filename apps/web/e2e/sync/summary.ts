/**
 * TEST INFRASTRUCTURE. The SYNC-HIDDEN run's numbers: per client and per
 * change, the p50 and p95 of the time from the Node's receipt to the page
 * showing the change, and whether each p95 stays within the budget.
 */

/** One run: the change, how long each page took (absent when it never showed) and the window's state. */
export type Sample = {
  readonly appState: { readonly minimized: boolean; readonly visible: boolean };
  readonly desktopMs?: number;
  /** How long the app took to answer the read: its main thread runs the read. */
  readonly desktopReadMs: number;
  readonly index: number;
  readonly kind: string;
  readonly webMs?: number;
};

/** The p50 and p95 of one client's runs, and the count of changes it never showed. */
export type Spread = {
  readonly missed: number;
  readonly p50: number;
  readonly p95: number;
  readonly runs: number;
};

/** The nearest-rank percentile of `values`; a change never shown counts as infinite. */
export const percentile = (values: readonly number[], rank: number): number => {
  const sorted = values.toSorted((left, right) => left - right);
  const index = Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1);
  return sorted[index] ?? Number.POSITIVE_INFINITY;
};

/** One client's times, `Infinity` where it never showed the change. */
const spreadOf = (times: readonly number[]): Spread => ({
  missed: times.filter((time) => time === Number.POSITIVE_INFINITY).length,
  p50: percentile(times, 50),
  p95: percentile(times, 95),
  runs: times.length,
});

const desktopOf = (sample: Sample) =>
  sample.desktopMs ?? Number.POSITIVE_INFINITY;

const webOf = (sample: Sample) => sample.webMs ?? Number.POSITIVE_INFINITY;

/** One client's spread over every run and per change. */
const clientOf = (
  samples: readonly Sample[],
  timeOf: (sample: Sample) => number,
) => ({
  all: spreadOf(samples.map(timeOf)),
  byKind: Object.fromEntries(
    [...new Set(samples.map((sample) => sample.kind))]
      .toSorted()
      .map((kind) => [
        kind,
        spreadOf(samples.filter((sample) => sample.kind === kind).map(timeOf)),
      ]),
  ),
});

/**
 * The run's summary: each client's spread over every run and per change.
 * Within the budget means each client's p95 stays at most `budgetMs`; without
 * a budget (0) the run always passes. `web` false: the run had no browser
 * page, as in the remote case.
 */
export const summaryOf = (
  samples: readonly Sample[],
  {
    budgetMs,
    state,
    web: measuresWeb,
  }: {
    readonly budgetMs: number;
    readonly state: string;
    readonly web: boolean;
  },
) => {
  const desktop = clientOf(samples, desktopOf);
  const web = measuresWeb ? clientOf(samples, webOf) : undefined;
  return {
    budgetMs,
    desktop,
    state,
    ...(web === undefined ? {} : { web }),
    withinBudget:
      budgetMs <= 0 ||
      (desktop.all.p95 <= budgetMs && (web?.all.p95 ?? 0) <= budgetMs),
  };
};
