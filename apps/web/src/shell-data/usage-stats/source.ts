import {
  Context,
  type Duration,
  Effect,
  Layer,
  type Option,
  type Stream,
} from "effect";

import type { Connection, Fault } from "../../connection";

import type { SessionUsage } from "./aggregate";
import {
  makeUsageCache,
  readSessionsUsage,
  readSessionUsage,
  type UsageSession,
} from "./read";

/**
 * Where a page's usage figures come from. A view reads through it and never
 * knows whether the figures arrive by polling or by push: `changes` is the
 * stream that makes a view read again at once, and `every` the wait between
 * reads when nothing pushes. The polling source has no changes and reads
 * every 15 s; a push source (once the browser stream relay, G01, exists)
 * emits on each `turn.completed` and needs no `every`.
 */
export type UsageSourceService = {
  readonly changes?: Stream.Stream<unknown>;
  readonly every?: Duration.Input;
  readonly session: (
    session: UsageSession,
  ) => Effect.Effect<SessionUsage, Fault, Connection>;
  readonly sessions: (
    sessions: readonly UsageSession[],
    listed: boolean,
  ) => Effect.Effect<Option.Option<readonly SessionUsage[]>, Fault, Connection>;
};

export class UsageSource extends Context.Service<
  UsageSource,
  UsageSourceService
>()("@maiaos/web/UsageSource") {}

/** How long the polling source waits after an answer before it reads again. */
export const POLL_EVERY = "15 seconds";

/** A usage source that polls the Node, with one cache for the page's lifetime. */
export const makePollingUsageSource = (): UsageSourceService => {
  const cache = makeUsageCache();
  return {
    every: POLL_EVERY,
    session: (session) => readSessionUsage(cache, session),
    sessions: (sessions, listed) => readSessionsUsage(cache, sessions, listed),
  };
};

/** The polling source as a layer, for a runtime or a test that provides it. */
export const pollingUsageSourceLayer = Layer.sync(
  UsageSource,
  makePollingUsageSource,
);

/** A program that reads one Session's use through the page's source. */
export const sessionUsage = (session: UsageSession) =>
  Effect.flatMap(Effect.service(UsageSource), (source) =>
    source.session(session),
  );

/** A program that reads a level's Sessions through the page's source. */
export const sessionsUsage = (
  sessions: readonly UsageSession[],
  listed: boolean,
) =>
  Effect.flatMap(Effect.service(UsageSource), (source) =>
    source.sessions(sessions, listed),
  );
