import type {
  ConnectionDetectResult,
  ConnectionListResult,
  DiscoverySessionsListResult,
  InstalledHarnessListResult,
  ProjectListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";
import { readEveryPage } from "@maiaos/sdk/browser/effect";
import { Clock, Effect, Option, Ref, type Stream } from "effect";

import { type Fault, FAULT_MESSAGES, readNode } from "../../../connection";
import type { LiveSource } from "../../../host";

/** The largest page the Node serves for a list. */
const PAGE_SIZE = 100;

/** How far back the import looks for sessions, the Node's default window. */
export const DISCOVERY_DAYS = 30;

/**
 * One read the onboarding shows on its own: the answer, or the Node's words
 * for why there is none; `busy` when the Node turned it away at its limit
 * (HTTP 429), so the page keeps what it showed and reads again.
 */
export type Answer<TValue> =
  | { readonly busy?: true; readonly ok: false; readonly text: string }
  | { readonly ok: true; readonly value: TValue };

const answer = <TValue, TContext>(
  read: Effect.Effect<TValue, Fault, TContext>,
): Effect.Effect<Answer<TValue>, never, TContext> =>
  read.pipe(
    Effect.match({
      onFailure: (fault): Answer<TValue> => ({
        ...(fault === "busy" ? { busy: true } : {}),
        ok: false,
        text: FAULT_MESSAGES[fault],
      }),
      onSuccess: (value): Answer<TValue> => ({ ok: true, value }),
    }),
  );

/** Everything the onboarding reads from the Node, each part on its own. */
export type OnboardingReading = {
  readonly connections: Answer<ConnectionListResult["items"]>;
  readonly detected: Answer<ConnectionDetectResult>;
  readonly discovery: Answer<DiscoverySessionsListResult>;
  readonly harnesses: Answer<InstalledHarnessListResult>;
  readonly now: number;
  readonly projects: Answer<ProjectListResult["items"]>;
  readonly remote: Answer<RemoteNodeListResult>;
};

/** The Claude Code and Codex sessions of the last month that Maia did not start: their metadata, no content. */
export const readDiscovery = readNode((client, options) =>
  client.listDiscoveredSessions(
    {
      limit: PAGE_SIZE,
      sinceDays: DISCOVERY_DAYS,
      sources: ["claude", "codex"],
    },
    options,
  ),
);

const listConnections = readNode((client, options) =>
  client.listConnections({ limit: PAGE_SIZE }, options),
).pipe(Effect.map(({ items }) => items));

const listProjects = readEveryPage((afterCursor) =>
  readNode((client, options) =>
    client.listProjects(
      {
        ...(afterCursor === undefined ? {} : { afterCursor }),
        limit: PAGE_SIZE,
      },
      options,
    ),
  ),
).pipe(Effect.map(({ items }) => items));

/**
 * One read of all the onboarding shows, every part at once. Each part fails
 * on its own, so a Node that refuses one read still shows the others, and
 * the step that needs it says why.
 */
export const readOnboarding = Effect.all(
  {
    connections: answer(listConnections),
    detected: answer(
      readNode((client, options) =>
        client.detectConnections({ upkeep: true }, options),
      ),
    ),
    discovery: answer(readDiscovery),
    harnesses: answer(
      readNode((client, options) => client.listInstalledHarnesses({}, options)),
    ),
    now: Clock.currentTimeMillis,
    projects: answer(listProjects),
    remote: answer(
      readNode((client, options) => client.listRemoteNodes({}, options)),
    ),
  },
  { concurrency: "unbounded" },
).pipe(Effect.map((reading): OnboardingReading => reading));

/** A part's new answer, or the one the page held when the Node turned the new read away as busy. */
const kept = <TValue>(
  held: Answer<TValue> | undefined,
  read: Answer<TValue>,
): Answer<TValue> =>
  !read.ok && read.busy === true && held?.ok === true ? held : read;

/** The reading with each part a busy Node turned away kept from the reading before. */
export const keptThroughBusy = (
  held: OnboardingReading | undefined,
  read: OnboardingReading,
): OnboardingReading => ({
  connections: kept(held?.connections, read.connections),
  detected: kept(held?.detected, read.detected),
  discovery: kept(held?.discovery, read.discovery),
  harnesses: kept(held?.harnesses, read.harnesses),
  now: read.now,
  projects: kept(held?.projects, read.projects),
  remote: kept(held?.remote, read.remote),
});

/** The last reading the page showed, which a busy part falls back to. */
export type HeldReading = Ref.Ref<Option.Option<OnboardingReading>>;

/** A fresh hold for one onboarding page. */
export const makeHeldReading = (): HeldReading =>
  Ref.makeUnsafe(Option.none<OnboardingReading>());

/** `readOnboarding`, with each busy part kept from the reading the page last showed. */
const readHolding = (held: HeldReading) =>
  readOnboarding.pipe(
    Effect.flatMap((read) =>
      Ref.modify(held, (before) => {
        const shown = keptThroughBusy(Option.getOrUndefined(before), read);
        return [shown, Option.some(shown)];
      }),
    ),
  );

/**
 * The onboarding's one live source: read every minute, every 5 seconds
 * while the page waits for a new machine, and at once on each `wake` event
 * (the window regaining focus after a command run in a terminal).
 */
export const onboardingSource = (input: {
  readonly fast: boolean;
  readonly held: HeldReading;
  readonly wake: Stream.Stream<unknown>;
}): LiveSource<OnboardingReading, Fault> => ({
  every: input.fast ? "5 seconds" : "60 seconds",
  onDefect: "offline",
  read: readHolding(input.held),
  wake: input.wake,
});
