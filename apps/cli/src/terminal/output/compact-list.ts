import type {
  TerminalEventsListResult,
  TerminalListResult,
  TerminalReadResult,
  TerminalShowResult,
} from "@maiaos/sdk";

type ProtocolTerminal = TerminalListResult["items"][number];
type ProtocolUnavailable = Extract<
  ProtocolTerminal,
  { readonly state: "unavailable" }
>;
type ProtocolLive = Exclude<ProtocolTerminal, ProtocolUnavailable>;
type ProtocolCleanup = ProtocolLive["cleanup"];
type ProtocolExit = NonNullable<
  Extract<ProtocolLive, { readonly exit?: unknown }>["exit"]
>;
type ProtocolEvent = TerminalEventsListResult["items"][number];
type ProtocolLegacyEvent = Extract<
  ProtocolEvent,
  { readonly eventType: unknown }
>;
type ProtocolLiveEvent = Exclude<ProtocolEvent, ProtocolLegacyEvent>;
type ProtocolChunk = TerminalReadResult["items"][number];

export type CliOutputAudience = "human" | "json";

type ProtocolUnknownCleanup = Extract<
  ProtocolCleanup,
  { readonly state: "unknown" }
>;

type CliTerminalCleanup =
  | {
      readonly failure?: ProtocolUnknownCleanup["failure"];
      readonly reason: ProtocolUnknownCleanup["reason"];
      readonly state: "unknown";
    }
  | { readonly state: Exclude<ProtocolCleanup["state"], "unknown"> };

type CliUnavailableTerminal = {
  readonly id: ProtocolUnavailable["id"];
  readonly projectId: ProtocolUnavailable["projectId"];
  readonly revision: ProtocolUnavailable["revision"];
  readonly state: ProtocolUnavailable["state"];
  readonly unavailability: ProtocolUnavailable["unavailability"];
  readonly workspaceId: ProtocolUnavailable["workspaceId"];
  readonly workspaceRevision: ProtocolUnavailable["workspaceRevision"];
};

type CliHumanLiveCapability = {
  readonly capability: {
    readonly tier: ProtocolLive["capability"]["tier"];
  };
};

type CliLiveTerminalFields = {
  readonly cleanup?: CliTerminalCleanup;
  readonly exit?: ProtocolExit;
  readonly generation: ProtocolLive["generation"];
  readonly id: ProtocolLive["id"];
  readonly projectId: ProtocolLive["projectId"];
  readonly revision: ProtocolLive["revision"];
  readonly state: ProtocolLive["state"];
  readonly workspaceId: ProtocolLive["workspaceId"];
  readonly workspaceRevision: ProtocolLive["workspaceRevision"];
};

export type CliLiveTerminal<TAudience extends CliOutputAudience = "json"> =
  TAudience extends "human"
    ? CliLiveTerminalFields & CliHumanLiveCapability
    : CliLiveTerminalFields;

export type CliTerminalListItem<TAudience extends CliOutputAudience = "json"> =
  CliLiveTerminal<TAudience> | CliUnavailableTerminal;

export type CliTerminalShowTerminal<
  TAudience extends CliOutputAudience = "json",
> =
  | (CliLiveTerminal<TAudience> & {
      readonly viewport: ProtocolLive["viewport"];
    })
  | CliUnavailableTerminal;

export type CliTerminalListResult<
  TAudience extends CliOutputAudience = "json",
> = {
  readonly command: "terminal.list";
  readonly count: number;
  readonly items: readonly CliTerminalListItem<TAudience>[];
  readonly live?: TerminalListResult["live"];
  readonly nextCursor?: TerminalListResult["nextCursor"];
  readonly workspaceId: ProtocolTerminal["workspaceId"];
};

export type CliTerminalShowResult<
  TAudience extends CliOutputAudience = "json",
> = {
  readonly command: "terminal.show";
  readonly live?: TerminalShowResult["live"];
  readonly terminal: CliTerminalShowTerminal<TAudience>;
};

type CliLegacyEventFields = {
  readonly cursor: string;
  readonly type: ProtocolLegacyEvent["eventType"];
  readonly unavailability: ProtocolUnavailable["unavailability"];
};

type CliLegacyTerminalEvent<TAudience extends CliOutputAudience = "json"> =
  TAudience extends "human"
    ? CliLegacyEventFields & {
        readonly globalCursor: ProtocolLegacyEvent["globalCursor"];
      }
    : CliLegacyEventFields;

export type CliTerminalEvent<TAudience extends CliOutputAudience = "json"> =
  | CliLegacyTerminalEvent<TAudience>
  | {
      readonly cleanup: CliTerminalCleanup;
      readonly cursor: string;
      readonly type: "cleanup";
    }
  | {
      readonly cursor: string;
      readonly exit: ProtocolExit;
      readonly type: "exit";
    }
  | {
      readonly cursor: string;
      readonly headCursor: string;
      readonly oldestAvailableCursor: string;
      readonly reason: Extract<
        ProtocolLiveEvent,
        { readonly type: "gap" }
      >["reason"];
      readonly recovery: Extract<
        ProtocolLiveEvent,
        { readonly type: "gap" }
      >["recovery"];
      readonly requestedAfterCursor?: string;
      readonly type: "gap";
    }
  | {
      readonly cursor: string;
      readonly leaseId: string;
      readonly reason: Extract<
        ProtocolLiveEvent,
        { readonly type: "controller-revoked" }
      >["reason"];
      readonly type: "controller-revoked";
    }
  | {
      readonly cursor: string;
      readonly previousCleanup: CliTerminalCleanup;
      readonly previousGeneration: number;
      readonly previousRevision: string;
      readonly previousState: ProtocolLive["state"];
      readonly terminal: CliTerminalListItem<TAudience>;
      readonly transition: Extract<
        ProtocolLiveEvent,
        { readonly type: "lifecycle-transition" }
      >["transition"];
      readonly type: "lifecycle-transition";
    }
  | {
      readonly cursor: string;
      readonly type: "output";
    };

export type CliTerminalEventsResult<
  TAudience extends CliOutputAudience = "json",
> = {
  readonly command: "terminal.events";
  readonly count: number;
  readonly headCursor: TerminalEventsListResult["headTerminalCursor"];
  readonly items: readonly CliTerminalEvent<TAudience>[];
  readonly live?: TerminalEventsListResult["live"];
  readonly nextCursor?: TerminalEventsListResult["nextTerminalCursor"];
  readonly oldestRetainedCursor?: TerminalEventsListResult["oldestRetainedCursor"];
  readonly terminalId: TerminalEventsListResult["terminalId"];
};

type CliTerminalChunk = {
  readonly bytesBase64: ProtocolChunk["bytesBase64"];
  readonly cursor: ProtocolChunk["cursor"];
  readonly generation?: number;
};

export type CliTerminalReadResult = {
  readonly command: "terminal.read";
  readonly count: number;
  readonly gap?: TerminalReadResult["gap"];
  readonly headChunkCursor: TerminalReadResult["headChunkCursor"];
  readonly items: readonly CliTerminalChunk[];
  readonly nextChunkCursor?: TerminalReadResult["nextChunkCursor"];
  readonly terminalId: TerminalReadResult["terminalId"];
};

const projectCleanup = (cleanup: ProtocolCleanup): CliTerminalCleanup =>
  cleanup.state === "unknown"
    ? {
        ...(cleanup.failure === undefined
          ? {}
          : {
              failure: {
                message: cleanup.failure.message,
                step: cleanup.failure.step,
              },
            }),
        reason: cleanup.reason,
        state: cleanup.state,
      }
    : { state: cleanup.state };

const projectOptionalCleanup = (
  cleanup: ProtocolCleanup,
): Record<string, never> | { readonly cleanup: CliTerminalCleanup } =>
  cleanup.state === "pending" ? {} : { cleanup: projectCleanup(cleanup) };

const projectExit = (exit: ProtocolExit): ProtocolExit => ({
  ...(exit.code === undefined ? {} : { code: exit.code }),
  observedAt: exit.observedAt,
  ...(exit.signal === undefined ? {} : { signal: exit.signal }),
});

const projectOptionalExit = (
  terminal: ProtocolLive,
): Record<string, never> | { readonly exit: ProtocolExit } =>
  "exit" in terminal && terminal.exit !== undefined
    ? { exit: projectExit(terminal.exit) }
    : {};

const projectUnavailableTerminal = (
  terminal: ProtocolUnavailable,
): CliUnavailableTerminal => ({
  id: terminal.id,
  projectId: terminal.projectId,
  revision: terminal.revision,
  state: terminal.state,
  unavailability: terminal.unavailability,
  workspaceId: terminal.workspaceId,
  workspaceRevision: terminal.workspaceRevision,
});

const projectLiveTerminal = (
  terminal: ProtocolLive,
  includeViewport: boolean,
  audience: CliOutputAudience,
): CliLiveTerminalFields & {
  readonly capability?: CliHumanLiveCapability["capability"];
  readonly viewport?: ProtocolLive["viewport"];
} => ({
  ...(audience === "human"
    ? { capability: { tier: terminal.capability.tier } }
    : {}),
  ...projectOptionalCleanup(terminal.cleanup),
  ...projectOptionalExit(terminal),
  generation: terminal.generation,
  id: terminal.id,
  projectId: terminal.projectId,
  revision: terminal.revision,
  state: terminal.state,
  ...(includeViewport
    ? {
        viewport: {
          columns: terminal.viewport.columns,
          rows: terminal.viewport.rows,
        },
      }
    : {}),
  workspaceId: terminal.workspaceId,
  workspaceRevision: terminal.workspaceRevision,
});

export const terminalOutputAudience = (json: boolean): CliOutputAudience =>
  json ? "json" : "human";

export const projectTerminalListItem = <
  TAudience extends CliOutputAudience = "json",
>(
  terminal: ProtocolTerminal,
  audience: TAudience = "json" as TAudience,
): CliTerminalListItem<TAudience> =>
  (terminal.state === "unavailable"
    ? projectUnavailableTerminal(terminal)
    : projectLiveTerminal(
        terminal,
        false,
        audience,
      )) as CliTerminalListItem<TAudience>;

const projectTerminalShowTerminal = <
  TAudience extends CliOutputAudience = "json",
>(
  terminal: ProtocolTerminal,
  audience: TAudience = "json" as TAudience,
): CliTerminalShowTerminal<TAudience> =>
  (terminal.state === "unavailable"
    ? projectUnavailableTerminal(terminal)
    : projectLiveTerminal(
        terminal,
        true,
        audience,
      )) as CliTerminalShowTerminal<TAudience>;

export const projectTerminalListResult = <
  TAudience extends CliOutputAudience = "json",
>(
  value: TerminalListResult,
  workspaceId: ProtocolTerminal["workspaceId"],
  audience: TAudience = "json" as TAudience,
): CliTerminalListResult<TAudience> => ({
  command: "terminal.list",
  count: value.items.length,
  items: value.items.map((item) => projectTerminalListItem(item, audience)),
  ...(value.live === undefined ? {} : { live: value.live }),
  ...(value.nextCursor === undefined ? {} : { nextCursor: value.nextCursor }),
  workspaceId: value.items[0]?.workspaceId ?? workspaceId,
});

export const projectTerminalShowResult = <
  TAudience extends CliOutputAudience = "json",
>(
  value: TerminalShowResult,
  audience: TAudience = "json" as TAudience,
): CliTerminalShowResult<TAudience> => ({
  command: "terminal.show",
  ...(value.live === undefined ? {} : { live: value.live }),
  terminal: projectTerminalShowTerminal(value.terminal, audience),
});

const projectLegacyEvent = <TAudience extends CliOutputAudience>(
  event: ProtocolLegacyEvent,
  audience: TAudience,
): CliLegacyTerminalEvent<TAudience> =>
  ({
    cursor: event.terminalCursor,
    ...(audience === "human" ? { globalCursor: event.globalCursor } : {}),
    type: event.eventType,
    unavailability: {
      code: event.payload.code,
      platform: event.payload.platform,
    } as ProtocolUnavailable["unavailability"],
  }) as CliLegacyTerminalEvent<TAudience>;

const projectCleanupEvent = (
  event: Extract<ProtocolLiveEvent, { readonly type: "cleanup" }>,
): Extract<CliTerminalEvent, { readonly type: "cleanup" }> => ({
  cleanup: projectCleanup(event.cleanup),
  cursor: event.cursor,
  type: "cleanup",
});

const projectControllerRevokedEvent = (
  event: Extract<ProtocolLiveEvent, { readonly type: "controller-revoked" }>,
): Extract<CliTerminalEvent, { readonly type: "controller-revoked" }> => ({
  cursor: event.cursor,
  leaseId: event.leaseId,
  reason: event.reason,
  type: "controller-revoked",
});

const projectExitEvent = (
  event: Extract<ProtocolLiveEvent, { readonly type: "exit" }>,
): Extract<CliTerminalEvent, { readonly type: "exit" }> => ({
  cursor: event.cursor,
  exit: projectExit(event.exit),
  type: "exit",
});

const projectGapEvent = (
  event: Extract<ProtocolLiveEvent, { readonly type: "gap" }>,
): Extract<CliTerminalEvent, { readonly type: "gap" }> => ({
  cursor: event.cursor,
  headCursor: event.headCursor,
  oldestAvailableCursor: event.oldestAvailableCursor,
  reason: event.reason,
  recovery: event.recovery,
  ...(event.requestedAfterCursor === undefined
    ? {}
    : { requestedAfterCursor: event.requestedAfterCursor }),
  type: "gap",
});

const projectLifecycleEvent = <TAudience extends CliOutputAudience>(
  event: Extract<ProtocolLiveEvent, { readonly type: "lifecycle-transition" }>,
  audience: TAudience,
): Extract<
  CliTerminalEvent<TAudience>,
  { readonly type: "lifecycle-transition" }
> => ({
  cursor: event.cursor,
  previousCleanup: projectCleanup(event.previousCleanup),
  previousGeneration: event.previousGeneration,
  previousRevision: event.previousRevision,
  previousState: event.previousState,
  terminal: projectTerminalListItem(event.terminal, audience),
  transition: event.transition,
  type: "lifecycle-transition",
});

const projectLiveEvent = <TAudience extends CliOutputAudience>(
  event: ProtocolLiveEvent,
  audience: TAudience,
): CliTerminalEvent<TAudience> => {
  switch (event.type) {
    case "cleanup":
      return projectCleanupEvent(event);
    case "controller-revoked":
      return projectControllerRevokedEvent(event);
    case "exit":
      return projectExitEvent(event);
    case "gap":
      return projectGapEvent(event);
    case "lifecycle-transition":
      return projectLifecycleEvent(event, audience);
    case "output":
      return { cursor: event.cursor, type: "output" };
  }
};

export const projectTerminalEvent = <
  TAudience extends CliOutputAudience = "json",
>(
  event: ProtocolEvent,
  audience: TAudience = "json" as TAudience,
): CliTerminalEvent<TAudience> =>
  "eventType" in event
    ? projectLegacyEvent(event, audience)
    : projectLiveEvent(event, audience);

export const projectTerminalEventsResult = <
  TAudience extends CliOutputAudience = "json",
>(
  value: TerminalEventsListResult,
  audience: TAudience = "json" as TAudience,
): CliTerminalEventsResult<TAudience> => ({
  command: "terminal.events",
  count: value.items.length,
  headCursor: value.headTerminalCursor,
  items: value.items.map((event) => projectTerminalEvent(event, audience)),
  ...(value.live === undefined ? {} : { live: value.live }),
  ...(value.nextTerminalCursor === undefined
    ? {}
    : { nextCursor: value.nextTerminalCursor }),
  ...(value.oldestRetainedCursor === undefined
    ? {}
    : { oldestRetainedCursor: value.oldestRetainedCursor }),
  terminalId: value.terminalId,
});

export const projectTerminalChunk = (
  chunk: ProtocolChunk,
): CliTerminalChunk => ({
  bytesBase64: chunk.bytesBase64,
  cursor: chunk.cursor,
  ...("generation" in chunk ? { generation: chunk.generation } : {}),
});

export const projectTerminalReadResult = (
  value: TerminalReadResult,
): CliTerminalReadResult => ({
  command: "terminal.read",
  count: value.items.length,
  ...(value.gap === undefined ? {} : { gap: value.gap }),
  headChunkCursor: value.headChunkCursor,
  items: value.items.map(projectTerminalChunk),
  ...(value.nextChunkCursor === undefined
    ? {}
    : { nextChunkCursor: value.nextChunkCursor }),
  terminalId: value.terminalId,
});
