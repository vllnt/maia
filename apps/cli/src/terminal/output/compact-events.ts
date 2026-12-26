import type { TerminalEventsListResult } from "@maiaos/sdk";

import {
  type CliOutputAudience,
  type CliTerminalCleanup,
  type CliTerminalListItem,
  projectCleanup,
  projectExit,
  projectTerminalListItem,
  type ProtocolExit,
  type ProtocolLive,
  type ProtocolUnavailable,
} from "./compact-list.js";

type ProtocolEvent = TerminalEventsListResult["items"][number];
type ProtocolLegacyEvent = Extract<
  ProtocolEvent,
  { readonly eventType: unknown }
>;
type ProtocolLiveEvent = Exclude<ProtocolEvent, ProtocolLegacyEvent>;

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
