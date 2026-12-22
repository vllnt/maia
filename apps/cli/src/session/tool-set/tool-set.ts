import {
  type LocalNodeCallResult,
  type Session,
  type SessionShowResult,
  sessionToolsSetConfirmParametersSchema,
  sessionToolsSetPreviewParametersSchema,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  fields,
  type OutputContext,
  reportError,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  type ParsedOptions,
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import {
  type CliNodeCall,
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";
import { requirePipedAlone } from "../fork/index.js";

type ToolSet = Pick<Session, "mcpServers" | "tools">;
type Preview = LocalNodeCallResult<"session.tools.set.preview">;
type Confirmation = LocalNodeCallResult<"session.tools.set.confirm">;

type Context = OutputContext & {
  readonly dependencies: {
    readonly call?: CliNodeCall;
    readonly showSession: (
      sessionId: string,
    ) => CliNodeEffect<SessionShowResult>;
  };
};

const toolSetOf = ({ mcpServers, tools }: ToolSet): ToolSet => ({
  ...(mcpServers === undefined ? {} : { mcpServers }),
  ...(tools === undefined ? {} : { tools }),
});

const describeGroups = (tools?: null | ToolSet["tools"]) =>
  tools == undefined ? "Node defaults" : tools.join(", ") || "Core only";

const describeServers = (servers?: ToolSet["mcpServers"]) =>
  servers?.join(", ") || "None";

type Shown = LocalNodeCallResult<"session.tools.show">;

const SOURCE_TEXT = { "node-defaults": "node defaults", saved: "saved" };

const describeSource = (
  source: Shown["source"],
  tools?: null | ToolSet["tools"],
) => {
  if (source === undefined) return "Unknown";
  return source === "saved"
    ? `${SOURCE_TEXT.saved}: ${describeGroups(tools)}`
    : SOURCE_TEXT[source];
};

/** What the Node shows the Session at start, beside its saved selection. */
const effectiveOf = ({ loaded, offered, source, tools }: Shown) => ({
  effective: { loaded, offered, tools },
  ...(source === undefined ? {} : { source }),
});

type ShowResult = ToolSet &
  ReturnType<typeof effectiveOf> & { readonly sessionId: string };

const showText = ({
  effective,
  mcpServers,
  sessionId,
  source,
  tools,
}: ShowResult) =>
  fields([
    ["Session", sessionId],
    ["Source", describeSource(source, tools)],
    ["Tools", effective.tools.join(", ") || "None"],
    [
      "Can load",
      effective.offered.map(({ group }) => group).join(", ") || "None",
    ],
    ["MCP servers", describeServers(mcpServers)],
  ]);

const unavailableRead = () =>
  Effect.fail(new CliArgumentError("Session tool reads are unavailable."));

/**
 * Reads the saved selection with the operator's Session read, and the tools
 * the Session starts with from the Node's own listing: the saved groups, or
 * the Node's defaults without them.
 */
export const runSessionToolsShow = (
  tokens: readonly string[],
  context: Context,
) =>
  Effect.gen(function* () {
    const { positionals } = parseOptions(tokens, new Set());
    requirePositionals(positionals, 1);
    const sessionId = positionals[0] ?? "";
    const { call } = context.dependencies;
    if (call === undefined) return yield* unavailableRead();
    const shown = yield* call("session.tools.show", { sessionId });
    if (!shown.ok) return reportError(shown.error, context);
    const result = yield* context.dependencies.showSession(sessionId);
    return writeNodeResult(result, context, {
      toResult: ({ session }) => ({
        command: "session.tools.show",
        result: {
          sessionId: session.id,
          ...toolSetOf(session),
          ...effectiveOf(shown.value),
        },
      }),
      toText: ({ result: shownSet }) => showText(shownSet),
    });
  });

const nodeDefaultGroups = Option.getOrNull(Option.none());

const selectedGroups = (groups: string | undefined) => {
  if (groups === undefined) return {};
  if (groups === "defaults") return { tools: nodeDefaultGroups };
  return { tools: groups === "core" ? [] : groups.split(",") };
};

const selectedServers = (servers: string | undefined, clear: boolean) => {
  if (clear) return { mcpServers: [] };
  return servers === undefined ? {} : { mcpServers: servers.split(",") };
};

const previewChange = (call: CliNodeCall, parsed: ParsedOptions) =>
  Effect.gen(function* () {
    const { flags, options, positionals } = parsed;
    requirePositionals(positionals, 1);
    const tools = options.get("--tools");
    const servers = options.get("--mcp");
    const clearMcp = flags.has("--clear-mcp");
    if (servers !== undefined && clearMcp)
      return yield* new CliArgumentError(
        "Use one of '--mcp' or '--clear-mcp'.",
      );
    if (tools === undefined && servers === undefined && !clearMcp)
      return yield* new CliArgumentError(
        "Choose '--tools', '--mcp', or '--clear-mcp'.",
      );
    const checked = sessionToolsSetPreviewParametersSchema.safeParse({
      change: {
        ...selectedGroups(tools),
        ...selectedServers(servers, clearMcp),
      },
      commandId: yield* commandIdentifier(options.get("--command-id")),
      sessionId: positionals[0],
    });
    if (!checked.success)
      return yield* new CliArgumentError(
        "Use distinct comma-separated group IDs with '--tools' and registered names with '--mcp'.",
      );
    return yield* call("session.tools.set.preview", checked.data);
  });

const previewText = ({ change, commandId, current, sessionId }: Preview) =>
  fields([
    ["Session", sessionId],
    ["Tools", describeGroups(current.tools)],
    ["MCP servers", describeServers(current.mcpServers)],
    [
      "Next tools",
      change.tools === undefined
        ? "Keep current"
        : describeGroups(change.tools),
    ],
    [
      "Next MCP servers",
      change.mcpServers === undefined
        ? "Keep current"
        : describeServers(change.mcpServers),
    ],
    ["Command ID", commandId],
  ]);

const confirmedText = ({ receipt, session }: Confirmation) =>
  fields([
    ["Session", session.id],
    ["Tools", describeGroups(session.tools)],
    ["MCP servers", describeServers(session.mcpServers)],
    ["Receipt", receipt.receiptId],
  ]);

const writeToolResult =
  <T extends Confirmation | Preview>(
    context: Context,
    toText: (result: T) => string,
  ) =>
  (value: CliNodeResult<T>) =>
    writeNodeResult(value, context, {
      toResult: (result) => ({ command: result.method, result }),
      toText: ({ result }) => toText(result),
    });

const confirmChange = (call: CliNodeCall) => (preview: object) =>
  Effect.flatMap(
    confirmParameters(sessionToolsSetConfirmParametersSchema, preview, [
      "current",
    ]),
    (parameters) => call("session.tools.set.confirm", parameters),
  );

const setOptions = new Set(["--tools", "--mcp", "--command-id"]);
const setFlags = new Set([...TWO_PHASE_FLAGS, "--clear-mcp"]);

/** Previews an exact Session edit and confirms it with the proof returned by the Node. */
export const runSessionToolsSet = (
  tokens: readonly string[],
  context: Context,
) =>
  Effect.suspend(() => {
    const parsed = parseOptions(tokens, setOptions, setFlags);
    const mode = readTwoPhaseMode(parsed.flags, context);
    if (mode === "confirm-stdin")
      requirePipedAlone(parsed, "Session, tool set and command ID");
    const { call } = context.dependencies;
    if (call === undefined)
      return Effect.fail(
        new CliArgumentError("Session tool changes are unavailable."),
      );
    return runTwoPhase({
      confirm: confirmChange(call),
      context,
      mode,
      preview: () => previewChange(call, parsed),
      prompt: {
        describe: previewText,
        question: "Change the tool set for the next turn?",
      },
      writeConfirm: writeToolResult(context, confirmedText),
      writePreview: writeToolResult(context, previewText),
    });
  });
