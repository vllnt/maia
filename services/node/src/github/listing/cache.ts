import { Clock, Deferred, Effect, FiberSet, Ref, type Scope } from "effect";

import {
  CODE_HOST_CACHE_ENTRIES,
  CODE_HOST_FRESH_SECONDS,
  CODE_HOST_MAX_STALE_SECONDS,
  CODE_HOST_READS_PER_MINUTE,
} from "../index.js";

/** A read that may pass with a retry alone. */
export type TransientFailure = "rate_limited" | "unavailable";

type Cached<TValue> = {
  readonly observedAtMilliseconds: number;
  readonly value: TValue;
};
type Read<TValue> = Deferred.Deferred<Cached<TValue>, TransientFailure>;
type Entry<TValue> = {
  readonly cached?: Cached<TValue>;
  readonly lastError?: TransientFailure;
  readonly reading?: Read<TValue>;
};
type Entries<TValue> = ReadonlyMap<string, Entry<TValue>>;

/**
 * What the cache answers: the value and the time the Node read it, whether
 * a newer read runs now, and why the last read failed when the value is the
 * older one. No value means the first read failed.
 */
export type CacheAnswer<TValue> = {
  readonly observedAtMilliseconds: number;
  readonly refreshError?: TransientFailure;
  readonly refreshing: boolean;
  readonly value?: TValue;
};

export type CacheRequest<TValue> = {
  readonly key: string;
  readonly read: Effect.Effect<TValue, TransientFailure>;
  /** Wait for a new read even while the cached value stays fresh. */
  readonly refresh: boolean;
};

export type CodeHostCache<TValue> = {
  /** Drops the answers whose keys match; a read in flight still settles its own key. */
  readonly forget: (matches: (key: string) => boolean) => Effect.Effect<void>;
  /**
   * The cached value while fresh. Past that, while younger than the stale
   * bound, the cached value at once and one read in the background. Without
   * a value, past the bound or when `refresh` asks, it waits for a read. A key
   * never has more than one read in flight; every caller joins it.
   */
  readonly get: (
    request: CacheRequest<TValue>,
  ) => Effect.Effect<CacheAnswer<TValue>>;
};

/** Whether one more code host read may start at the given time, counting it when it may. */
export type ReadBudget = (now: number) => Effect.Effect<boolean>;

type Budget = { readonly used: number; readonly windowStart: number };

const MINUTE = 60_000;
const FRESH = CODE_HOST_FRESH_SECONDS * 1000;
const STALE = CODE_HOST_MAX_STALE_SECONDS * 1000;

/**
 * The reads every code host cache of the Node shares: at most
 * `CODE_HOST_READS_PER_MINUTE` in each minute. A read past it fails as rate
 * limited without running `gh`.
 */
export const makeReadBudget: Effect.Effect<ReadBudget> = Effect.map(
  Ref.make<Budget>({ used: 0, windowStart: 0 }),
  (budget) => (now) =>
    Ref.modify(budget, ({ used, windowStart }): [boolean, Budget] => {
      const window = now - windowStart >= MINUTE ? now : windowStart;
      const spent = window === windowStart ? used : 0;
      return spent < CODE_HOST_READS_PER_MINUTE
        ? [true, { used: spent + 1, windowStart: window }]
        : [false, { used: spent, windowStart: window }];
    }),
);

/** The oldest settled answers go first once the cache holds more than its bound. */
const bounded = <TValue>(entries: Entries<TValue>): Entries<TValue> => {
  if (entries.size <= CODE_HOST_CACHE_ENTRIES) return entries;
  const oldest = new Set(
    [...entries]
      .filter(([, entry]) => entry.reading === undefined)
      .toSorted(
        ([, left], [, right]) =>
          (left.cached?.observedAtMilliseconds ?? 0) -
          (right.cached?.observedAtMilliseconds ?? 0),
      )
      .slice(0, entries.size - CODE_HOST_CACHE_ENTRIES)
      .map(([key]) => key),
  );
  return new Map([...entries].filter(([key]) => !oldest.has(key)));
};

type State<TValue> = {
  readonly admit: ReadBudget;
  readonly background: FiberSet.FiberSet;
  readonly entries: Ref.Ref<Entries<TValue>>;
};

type Outcome<TValue> =
  | { readonly _tag: "Failure"; readonly failure: TransientFailure }
  | { readonly _tag: "Success"; readonly success: Cached<TValue> };

/** A read's outcome becomes the entry: a new value, or the older one and why the read failed. */
const settle = <TValue>(
  { entries }: State<TValue>,
  key: string,
  outcome: Outcome<TValue>,
) =>
  Ref.update(entries, (known) => {
    const cached = known.get(key)?.cached;
    const entry: Entry<TValue> =
      outcome._tag === "Success"
        ? { cached: outcome.success }
        : {
            ...(cached === undefined ? {} : { cached }),
            lastError: outcome.failure,
          };
    return bounded(new Map(known).set(key, entry));
  });

/**
 * One read within the budget, stamped with the time it answered. A defect
 * fails it as unavailable, so the key's waiters always get an answer.
 */
const budgeted = <TValue>(
  admit: ReadBudget,
  read: Effect.Effect<TValue, TransientFailure>,
): Effect.Effect<Cached<TValue>, TransientFailure> =>
  Effect.gen(function* () {
    const admitted = yield* admit(yield* Clock.currentTimeMillis);
    if (!admitted) return yield* Effect.fail("rate_limited" as const);
    const value = yield* read;
    return { observedAtMilliseconds: yield* Clock.currentTimeMillis, value };
  }).pipe(Effect.catchDefect(() => Effect.fail("unavailable" as const)));

const runRead = <TValue>(
  state: State<TValue>,
  { key, read }: CacheRequest<TValue>,
  deferred: Read<TValue>,
) =>
  Effect.gen(function* () {
    const outcome = yield* Effect.result(budgeted(state.admit, read));
    yield* settle(state, key, outcome);
    yield* outcome._tag === "Success"
      ? Deferred.succeed(deferred, outcome.success)
      : Deferred.fail(deferred, outcome.failure);
  });

/**
 * The read in flight for the key, started now in the background when there
 * is none. No interruption separates claiming the key from starting its
 * read, so a claimed key always has a read that settles it.
 */
const readingOf = <TValue>(
  state: State<TValue>,
  request: CacheRequest<TValue>,
) =>
  Effect.gen(function* () {
    const mine = yield* Deferred.make<Cached<TValue>, TransientFailure>();
    const current = yield* Ref.modify(
      state.entries,
      (known): [Read<TValue>, Entries<TValue>] => {
        const entry = known.get(request.key) ?? {};
        return entry.reading === undefined
          ? [mine, new Map(known).set(request.key, { ...entry, reading: mine })]
          : [entry.reading, known];
      },
    );
    if (current === mine)
      yield* FiberSet.run(state.background, runRead(state, request, mine));
    return current;
  }).pipe(Effect.uninterruptible);

type Status = {
  readonly error?: TransientFailure | undefined;
  readonly refreshing: boolean;
};

/** A cached value as an answer, or no value when there is none. */
const answerOf = <TValue>(
  cached: Cached<TValue> | undefined,
  now: number,
  { error, refreshing }: Status,
): CacheAnswer<TValue> => ({
  observedAtMilliseconds: cached?.observedAtMilliseconds ?? now,
  ...(error === undefined ? {} : { refreshError: error }),
  refreshing,
  ...(cached === undefined ? {} : { value: cached.value }),
});

type Seen<TValue> = {
  readonly cached?: Cached<TValue> | undefined;
  readonly now: number;
};

/** Waits for the key's read; when it fails, the older value stands while younger than the stale bound. */
const awaitRead = <TValue>(
  state: State<TValue>,
  request: CacheRequest<TValue>,
  { cached, now }: Seen<TValue>,
) =>
  Effect.map(
    Effect.result(Effect.flatMap(readingOf(state, request), Deferred.await)),
    (outcome): CacheAnswer<TValue> => {
      if (outcome._tag === "Success")
        return answerOf(outcome.success, now, { refreshing: false });
      const usable =
        cached !== undefined && now - cached.observedAtMilliseconds < STALE;
      return answerOf(usable ? cached : undefined, now, {
        error: outcome.failure,
        refreshing: false,
      });
    },
  );

const getFrom =
  <TValue>(state: State<TValue>): CodeHostCache<TValue>["get"] =>
  (request) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const entry = (yield* Ref.get(state.entries)).get(request.key) ?? {};
      const { cached, lastError, reading } = entry;
      const age = now - (cached?.observedAtMilliseconds ?? -Infinity);
      if (request.refresh || age >= STALE)
        return yield* awaitRead(state, request, { cached, now });
      if (age < FRESH)
        return answerOf(cached, now, {
          error: lastError,
          refreshing: reading !== undefined,
        });
      yield* readingOf(state, request);
      return answerOf(cached, now, { error: lastError, refreshing: true });
    });

const forgetFrom =
  <TValue>({ entries }: State<TValue>): CodeHostCache<TValue>["forget"] =>
  (matches) =>
    Ref.update(
      entries,
      (known) =>
        new Map(
          [...known].flatMap(([key, entry]): [string, Entry<TValue>][] => {
            if (!matches(key)) return [[key, entry]];
            return entry.reading === undefined
              ? []
              : [[key, { reading: entry.reading }]];
          }),
        ),
    );

/**
 * The Node's code host answers in memory, never durable: one entry per
 * repository and query, a fresh bound, a stale bound and the read budget
 * every cache shares. Background reads run in the caller's scope.
 */
export const makeCodeHostCache = <TValue>(
  admit: ReadBudget,
): Effect.Effect<CodeHostCache<TValue>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const state: State<TValue> = {
      admit,
      background: yield* FiberSet.make(),
      entries: yield* Ref.make<Entries<TValue>>(new Map()),
    };
    return { forget: forgetFrom(state), get: getFrom(state) };
  });
