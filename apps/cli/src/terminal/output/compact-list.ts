import type {
  TerminalListResult,
  TerminalReadResult,
  TerminalShowResult,
} from "@maiaos/sdk";

type ProtocolTerminal = TerminalListResult["items"][number];
export type ProtocolUnavailable = Extract<
  ProtocolTerminal,
  { readonly state: "unavailable" }
>;
export type ProtocolLive = Exclude<ProtocolTerminal, ProtocolUnavailable>;
type ProtocolCleanup = ProtocolLive["cleanup"];
export type ProtocolExit = NonNullable<
  Extract<ProtocolLive, { readonly exit?: unknown }>["exit"]
>;
type ProtocolChunk = TerminalReadResult["items"][number];

export type CliOutputAudience = "human" | "json";

type ProtocolUnknownCleanup = Extract<
  ProtocolCleanup,
  { readonly state: "unknown" }
>;

export type CliTerminalCleanup =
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

export const projectCleanup = (cleanup: ProtocolCleanup): CliTerminalCleanup =>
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

export const projectExit = (exit: ProtocolExit): ProtocolExit => ({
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
