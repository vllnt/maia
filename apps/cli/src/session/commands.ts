import type {
  SessionCreateResult,
  SessionInboxAckResult,
  SessionInboxCheckResult,
  SessionMessageSendResult,
  SessionResumeResult,
  SessionStartResult,
  SessionStopResult,
} from "@maiaos/sdk";
import {
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_OBSERVE_IDS,
  MAX_SESSION_STALL_AFTER_SECONDS,
  MIN_SESSION_STALL_AFTER_SECONDS,
  sessionBaseRefSchema,
  sessionCreateParametersSchema,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  type ParsedOptions,
  parseOptions,
  readCursor,
  readExpectedRevision,
  readPageSize,
  requirePositionals,
  writeNodeResult,
} from "../command-line/index.js";

import { runAgentPermissionCommand } from "./agent-permission.js";
import { runSessionAttach } from "./attach.js";
import type {
  CreateSessionInput,
  ListSessionsInput,
  StartSessionInput,
} from "./client.js";
import { runSessionArchive, runSessionDiff } from "./coding-commands.js";
import {
  runSessionTasks,
  type SessionTaskSource,
  type SessionTasksRequest,
} from "./create-tasks.js";
import { runSessionRelocateCommand } from "./relocate-commands.js";

const SESSION_CREATE_USAGE = "maia session create <workspace-id>";
const SESSION_CREATE_OPTIONS = new Set([
  "--base",
  "--command-id",
  "--connection",
  "--executor",
  "--model",
  "--agent-definition",
  "--agent-definition-version",
  "--agent-definition-digest",
  "--role",
]);

const summarizeSessionCreation = (result: SessionCreateResult) => ({
  ...(result.session.agentDefinitionRef === undefined
    ? {}
    : { agentDefinitionRef: result.session.agentDefinitionRef }),
  ...(result.session.executor === undefined
    ? {}
    : { executor: result.session.executor }),
  delivery: result.delivery,
  receipt: result.receipt,
  sessionId: result.session.id,
  state: result.session.state,
  workspaceId: result.session.workspaceId,
  workspaceRevision: result.session.workspaceRevision,
  ...(result.session.worktree === undefined
    ? {}
    : { worktree: result.session.worktree }),
});

const summarizeSessionLifecycle = (
  result: SessionResumeResult | SessionStartResult | SessionStopResult,
) => ({
  delivery: result.delivery,
  receipt: result.receipt,
  revision: result.session.revision,
  sessionId: result.session.id,
  state: result.session.state,
});

const readSessionEventPageSize = (value: string | undefined): number => {
  if (value === undefined) return 2;
  if (!/^(?:[1-9]|[12]\d|3[0-2])$/u.test(value)) {
    throw new CliArgumentError(
      "Option '--limit' must be an integer from 1 to 32 for session events.",
    );
  }
  return Number(value);
};

const readSessionCreateOptions = (
  tokens: readonly string[],
): CreateSessionInput => {
  const parsed = parseOptions(tokens, SESSION_CREATE_OPTIONS);
  requirePositionals(parsed.positionals, 1, SESSION_CREATE_USAGE);
  const workspaceId = parsed.positionals[0];
  if (workspaceId === undefined) {
    throw new CliArgumentError("The workspace identifier is missing.");
  }
  const input = readSessionSelection(parsed.options, workspaceId);
  const definition = readDefinitionSelection(parsed.options, input);
  requireOneSelection({ ...input, ...definition });
  return { ...input, ...definition };
};

/** A gateway connection takes `--executor` and `--model`; otherwise one selection. */
const requireOneSelection = (input: CreateSessionInput): void => {
  if (
    input.definitionRef !== undefined &&
    (input.connectionId !== undefined || input.executor !== undefined)
  )
    throw new CliArgumentError(
      "Use one of '--connection', '--executor' or '--agent-definition'.",
    );
  if (input.model !== undefined && input.connectionId === undefined)
    throw new CliArgumentError(
      "Option '--model' needs '--connection' with a gateway connection.",
    );
};

/** `--role` bounds what the Session's own credential reaches; the Node defaults to `worker`. */
const readSessionRole = (
  value: string | undefined,
): Pick<CreateSessionInput, "role"> => {
  if (value === undefined) return {};
  if (value === "worker" || value === "orchestrator") return { role: value };
  throw new CliArgumentError("Option '--role' must be worker or orchestrator.");
};

/** The command, account or executor kind, model, role and base ref a create names. */
const readSessionSelection = (
  options: ReadonlyMap<string, string>,
  workspaceId: string,
): CreateSessionInput => {
  const commandId = options.get("--command-id");
  const connectionId = options.get("--connection");
  const executor = readExecutorKind(options.get("--executor"));
  const model = options.get("--model");
  const selection = {
    ...(commandId === undefined ? {} : { commandId }),
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(executor === undefined ? {} : { executor }),
    ...(model === undefined ? {} : { model }),
    ...readSessionRole(options.get("--role")),
    workspaceId,
  };
  const baseRef = readBaseRef(options.get("--base"), selection);
  return { ...selection, ...(baseRef === undefined ? {} : { baseRef }) };
};

/**
 * `--base` makes a coding Session: its own worktree from that branch, tag or
 * commit; a Codex or Claude Code worker gets one, a Maia agent does not.
 */
const readBaseRef = (
  value: string | undefined,
  selection: Pick<CreateSessionInput, "connectionId" | "executor">,
): string | undefined => {
  if (value === undefined) return;
  if (selection.connectionId === undefined && selection.executor === undefined)
    throw new CliArgumentError(
      "Option '--base' needs '--connection' or '--executor'.",
    );
  if (sessionBaseRefSchema.safeParse(value).success) return value;
  throw new CliArgumentError(
    "Option '--base' must name a branch, tag or commit without ranges, revision suffixes or a leading dash.",
  );
};

/** `--executor` lets the Node pick the account with the most usage left. */
const readExecutorKind = (
  value: string | undefined,
): CreateSessionInput["executor"] => {
  if (value === undefined || value === "codex-cli" || value === "claude-code")
    return value;
  throw new CliArgumentError(
    "Option '--executor' must be codex-cli or claude-code.",
  );
};

const readDefinitionSelection = (
  options: ReadonlyMap<string, string>,
  input: CreateSessionInput,
): Pick<CreateSessionInput, "definitionRef"> => {
  const key = options.get("--agent-definition");
  const version = options.get("--agent-definition-version");
  const contentDigest = options.get("--agent-definition-digest");
  if (
    key === undefined &&
    version === undefined &&
    contentDigest === undefined
  ) {
    return {};
  }
  const validated = sessionCreateParametersSchema.safeParse({
    ...input,
    commandId: input.commandId ?? "command_validate",
    definitionRef: { contentDigest, key, version },
    expectedRevision: "0",
  });
  if (!validated.success) {
    throw new CliArgumentError(
      "Agent definition selection requires valid '--agent-definition', '--agent-definition-version', and '--agent-definition-digest' together.",
    );
  }
  return { definitionRef: validated.data.definitionRef };
};

const TASK_OPTIONS = new Set([
  ...SESSION_CREATE_OPTIONS,
  "--from-file",
  "--message",
  "--project",
  "--workspace",
]);

const taskSource = (parsed: ParsedOptions): SessionTaskSource | undefined => {
  const file = parsed.options.get("--from-file");
  const message = parsed.options.get("--message");
  const stdin = parsed.flags.has("--prompt-stdin");
  if (
    [file, message, stdin ? "" : undefined].filter(
      (value) => value !== undefined,
    ).length > 1
  )
    throw new CliArgumentError(
      "Use one of '--message', '--prompt-stdin' or '--from-file'.",
    );
  if (file !== undefined) return { kind: "file", path: file };
  if (message !== undefined) return { kind: "message", text: message };
  return stdin ? { kind: "stdin" } : undefined;
};

/** The Workspace a task batch names, if any; one at most, or a Project. */
const readTaskWorkspace = (parsed: ParsedOptions): string | undefined => {
  const [positional, ...extra] = parsed.positionals;
  const named = parsed.options.get("--workspace");
  if (
    extra.length > 0 ||
    (positional !== undefined && named !== undefined) ||
    (positional ?? named ?? parsed.options.get("--project")) === undefined
  )
    throw new CliArgumentError(
      "Name one Workspace, or a Project with '--project'.",
    );
  ["--command-id", "--agent-definition"].forEach((option) => {
    if (parsed.options.has(option))
      throw new CliArgumentError(
        `Option '${option}' does not apply to Session tasks.`,
      );
  });
  return positional ?? named;
};

/**
 * `--message`, `--prompt-stdin` and `--from-file` create, start and send a
 * first turn to each Session, in the named Workspace or the Project's default.
 */
const readSessionTasks = (
  parsed: ParsedOptions,
  source: SessionTaskSource,
): SessionTasksRequest => {
  const workspaceId = readTaskWorkspace(parsed);
  const projectId = parsed.options.get("--project");
  const { workspaceId: _placeholder, ...selection } = readSessionSelection(
    parsed.options,
    workspaceId ?? "workspace_default",
  );
  requireOneSelection({ ...selection, workspaceId: _placeholder });
  return {
    ...(projectId === undefined ? {} : { projectId }),
    selection,
    source,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  };
};

const runSessionCreate = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parsed = parseOptions(
    tokens,
    TASK_OPTIONS,
    new Set(["--prompt-stdin"]),
  );
  const source = taskSource(parsed);
  if (source !== undefined)
    return runSessionTasks(readSessionTasks(parsed, source), context);
  const input = readSessionCreateOptions(tokens);
  return Effect.gen(function* () {
    const result = yield* context.dependencies.createSession(input);
    return yield* Effect.sync(() =>
      writeNodeResult(result, context, (value) => ({
        command: "session.create",
        result: summarizeSessionCreation(value),
      })),
    );
  });
};

/** One Project with `--project`, or the whole Node with `--all`, filtered. */
const readSessionList = (tokens: readonly string[]): ListSessionsInput => {
  const parsed = parseOptions(
    tokens,
    new Set(["--after", "--limit", "--project", "--state"]),
    new Set(["--all", "--attention"]),
  );
  requirePositionals(
    parsed.positionals,
    0,
    "maia session list (--project <id> | --all)",
  );
  const projectId = parsed.options.get("--project");
  if ((projectId === undefined) === !parsed.flags.has("--all"))
    throw new CliArgumentError("Use one of '--project' or '--all'.");
  const states = parsed.options.get("--state")?.split(",");
  return {
    afterCursor: readCursor(parsed.options.get("--after")),
    limit: readPageSize(parsed.options.get("--limit")),
    ...(projectId === undefined ? {} : { projectId }),
    ...(parsed.flags.has("--attention") ? { attention: true } : {}),
    ...(states === undefined ? {} : { states }),
  };
};

const runSessionList = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const result = yield* context.dependencies.listSessions(
      readSessionList(tokens),
    );
    return writeNodeResult(result, context, (value) => ({
      command: "session.list",
      result: value,
    }));
  });

const runSessionShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set());
    requirePositionals(parsed.positionals, 1, "maia session show <session-id>");
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) {
      throw new CliArgumentError("The session identifier is missing.");
    }
    const result = yield* context.dependencies.showSession(sessionId);
    return writeNodeResult(result, context, (value) => ({
      command: "session.show",
      result: value,
    }));
  });

const readLifecycleInput = (parsed: ParsedOptions): StartSessionInput => {
  const sessionId = parsed.positionals[0];
  if (sessionId === undefined) {
    throw new CliArgumentError("The session identifier is missing.");
  }
  const commandId = parsed.options.get("--command-id");
  return {
    expectedRevision: readExpectedRevision(
      parsed.options.get("--expected-revision"),
    ),
    sessionId,
    ...(commandId === undefined ? {} : { commandId }),
  };
};

const parseSessionLifecycle = (
  verb: "resume" | "start" | "stop",
  tokens: readonly string[],
  flags: ReadonlySet<string> = new Set(),
): {
  readonly flags: ReadonlySet<string>;
  readonly input: StartSessionInput;
} => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-revision"]),
    flags,
  );
  requirePositionals(
    parsed.positionals,
    1,
    `maia session ${verb} <session-id> --expected-revision <revision>`,
  );
  return { flags: parsed.flags, input: readLifecycleInput(parsed) };
};

const runSessionStart = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { flags, input } = parseSessionLifecycle(
      "start",
      tokens,
      new Set(["--wait"]),
    );
    const result = yield* context.dependencies.startSession(input);
    if (!flags.has("--wait") || !result.ok)
      return writeNodeResult(result, context, (value) => ({
        command: "session.start",
        result: summarizeSessionLifecycle(value),
      }));
    return yield* waitUntilRunning(result.value, context);
  });

const RUNNING_DEADLINE_MILLISECONDS = 120_000;
const EXIT_NOT_RUNNING = 70;
const EXIT_STILL_STARTING = 74;

/** `--wait`: reports the Session once it runs or stops, or its state at the deadline. */
const waitUntilRunning = (
  started: SessionStartResult,
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { awaitSessionRunning } = context.dependencies;
    if (awaitSessionRunning === undefined)
      return yield* new CliArgumentError(
        "Waiting for a Session is unavailable.",
      );
    const awaited = yield* awaitSessionRunning({
      deadlineMilliseconds: RUNNING_DEADLINE_MILLISECONDS,
      sessionId: started.session.id,
    });
    const code = writeNodeResult(awaited, context, (session) => ({
      command: "session.start",
      result: {
        ...summarizeSessionLifecycle(started),
        revision: session.revision,
        state: session.state,
      },
    }));
    if (code !== 0 || !awaited.ok || awaited.value.state === "running")
      return code;
    return awaited.value.state === "failed" ||
      awaited.value.state.startsWith("stop")
      ? EXIT_NOT_RUNNING
      : EXIT_STILL_STARTING;
  });

/** Ends a Session's runtime: queued turns fail and in-flight turns settle unknown. */
const runSessionStop = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { input } = parseSessionLifecycle("stop", tokens);
    const { stopSession } = context.dependencies;
    if (stopSession === undefined)
      throw new CliArgumentError("Session stop is unavailable.");
    const result = yield* stopSession(input);
    return writeNodeResult(result, context, (value) => ({
      command: "session.stop",
      result: summarizeSessionLifecycle(value),
    }));
  });

/** Relaunches a stopped or failed Session, on its recorded thread when it has one. */
const runSessionResume = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const { input } = parseSessionLifecycle("resume", tokens);
    const { resumeSession } = context.dependencies;
    if (resumeSession === undefined)
      throw new CliArgumentError("Session resume is unavailable.");
    const result = yield* resumeSession(input);
    return writeNodeResult(result, context, (value) => ({
      command: "session.resume",
      result: summarizeSessionLifecycle(value),
    }));
  });

const runSessionEvents = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--after", "--limit"]));
    requirePositionals(
      parsed.positionals,
      1,
      "maia session events <session-id>",
    );
    const sessionId = parsed.positionals[0];
    if (sessionId === undefined) {
      throw new CliArgumentError("The session identifier is missing.");
    }
    const result = yield* context.dependencies.listSessionEvents({
      afterSessionCursor: readCursor(parsed.options.get("--after")),
      limit: readSessionEventPageSize(parsed.options.get("--limit")),
      sessionId,
    });
    return writeNodeResult(result, context, (value) => ({
      command: "session.events",
      result: value,
    }));
  });

const SESSION_OBSERVE_USAGE =
  "maia session observe [<session-id>...] [--stall-after <seconds>]";

const readStallAfter = (value: string | undefined): number | undefined => {
  if (value === undefined) return;
  const seconds = /^[1-9]\d{0,4}$/u.test(value) ? Number(value) : 0;
  if (
    seconds < MIN_SESSION_STALL_AFTER_SECONDS ||
    seconds > MAX_SESSION_STALL_AFTER_SECONDS
  )
    throw new CliArgumentError(
      `Option '--stall-after' must be an integer from ${String(MIN_SESSION_STALL_AFTER_SECONDS)} to ${String(MAX_SESSION_STALL_AFTER_SECONDS)} seconds.`,
    );
  return seconds;
};

/** Live runtime view of every running Session, or of the named ones. */
const runSessionObserve = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, new Set(["--stall-after"]));
    if (parsed.positionals.length > MAX_SESSION_OBSERVE_IDS)
      throw new CliArgumentError(`Usage: ${SESSION_OBSERVE_USAGE}`);
    const stallAfterSeconds = readStallAfter(
      parsed.options.get("--stall-after"),
    );
    const { observeSessions } = context.dependencies;
    if (observeSessions === undefined)
      throw new CliArgumentError("Session observation is unavailable.");
    const result = yield* observeSessions({
      ...(parsed.positionals.length === 0
        ? {}
        : { sessionIds: parsed.positionals }),
      ...(stallAfterSeconds === undefined ? {} : { stallAfterSeconds }),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "session.observe",
      result: value,
    }));
  });

const requireSessionOption = (
  options: ReadonlyMap<string, string>,
  name: string,
): string => {
  const value = options.get(name);
  if (value !== undefined) return value;
  throw new CliArgumentError(`Option '${name}' is required.`);
};

const requireAttachedFlag = (flags: ReadonlySet<string>): void => {
  if (flags.has("--attached")) return;
  throw new CliArgumentError("Option '--attached' is required.");
};

const summarizeMessageSend = (result: SessionMessageSendResult) => ({
  delivery: result.delivery,
  deliveryId: result.deliveryId,
  mailboxId: result.mailboxId,
  message: {
    createdAt: result.message.createdAt,
    digest: result.message.digest,
    id: result.message.id,
    recipientSessionId: result.message.recipientSessionId,
    senderSessionId: result.message.senderSessionId,
    workspaceId: result.message.workspaceId,
  },
  receipt: result.receipt,
  sequence: result.sequence,
});

const readSessionMessageBody = (context: CommandContext) => {
  if (context.io.stdin === undefined)
    throw new CliArgumentError("Session message body requires standard input.");
  return context.io.stdin({
    label: "Session message body",
    maxBytes: MAX_SESSION_MESSAGE_BODY_BYTES,
    maxChunks: 256,
  });
};

const parseSessionMessageSend = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--subject"]),
    new Set(["--attached", "--body-stdin"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia session message send <recipient-session-id> --attached --subject <text> --body-stdin",
  );
  requireAttachedFlag(parsed.flags);
  if (!parsed.flags.has("--body-stdin"))
    throw new CliArgumentError("Option '--body-stdin' is required.");
  const recipientSessionId = parsed.positionals[0];
  if (recipientSessionId === undefined)
    throw new CliArgumentError("The recipient Session identifier is missing.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    recipientSessionId,
    subject: requireSessionOption(parsed.options, "--subject"),
  };
};

const runSessionMessageSend = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const input = parseSessionMessageSend(tokens);
    const operation = context.dependencies.sendAttachedSessionMessage;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session messaging is unavailable.");
    const result = yield* operation({
      ...input,
      body: yield* readSessionMessageBody(context),
    });
    return writeNodeResult(result, context, (value) => ({
      command: "session.message.send",
      result: summarizeMessageSend(value),
    }));
  });

const projectInboxDelivery = (
  delivery: SessionInboxCheckResult["deliveries"][number],
) => ({
  attemptCount: delivery.attemptCount,
  deliveryId: delivery.id,
  firstCheckedAt: delivery.firstCheckedAt,
  lastCheckedAt: delivery.lastCheckedAt,
  mailboxId: delivery.mailboxId,
  message: delivery.message,
  sequence: delivery.sequence,
});

const readSessionInboxLimit = (value: string): number => {
  if (!/^\d+$/u.test(value))
    throw new CliArgumentError("Session inbox limit must be an integer.");
  const limit = Number(value);
  if (limit >= 1 && limit <= MAX_SESSION_INBOX_CHECK_LIMIT) return limit;
  throw new CliArgumentError(
    `Session inbox limit must be from 1 to ${String(MAX_SESSION_INBOX_CHECK_LIMIT)}.`,
  );
};

const parseSessionInboxCheck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--limit"]),
    new Set(["--attached"]),
  );
  requirePositionals(
    parsed.positionals,
    0,
    "maia session inbox check --attached",
  );
  requireAttachedFlag(parsed.flags);
  const limit = parsed.options.get("--limit");
  return {
    ...(limit === undefined ? {} : { limit: readSessionInboxLimit(limit) }),
  };
};

const runSessionInboxCheck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.checkAttachedSessionInbox;
    if (operation === undefined)
      throw new CliArgumentError("Attached Session inbox is unavailable.");
    const result = yield* operation(parseSessionInboxCheck(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "session.inbox.check",
      result: {
        count: value.deliveries.length,
        deliveries: value.deliveries.map(projectInboxDelivery),
        mailboxId: value.mailbox.id,
        mailboxRevision: value.mailbox.revision,
      },
    }));
  });

const summarizeInboxAck = (result: SessionInboxAckResult) => ({
  delivery: result.delivery,
  deliveryRecord: {
    acknowledgedAt: result.deliveryRecord.acknowledgedAt,
    acknowledgingSessionId: result.deliveryRecord.acknowledgingSessionId,
    deliveryId: result.deliveryRecord.id,
    mailboxId: result.deliveryRecord.mailboxId,
    messageId: result.deliveryRecord.message.id,
    sequence: result.deliveryRecord.sequence,
  },
  mailboxId: result.mailboxId,
  mailboxRevision: result.mailboxRevision,
  receipt: result.receipt,
});

const parseSessionInboxAck = (tokens: readonly string[]) => {
  const parsed = parseOptions(
    tokens,
    new Set(["--command-id", "--expected-mailbox-revision"]),
    new Set(["--attached"]),
  );
  requirePositionals(
    parsed.positionals,
    1,
    "maia session inbox ack <delivery-id> --attached --expected-mailbox-revision <revision>",
  );
  requireAttachedFlag(parsed.flags);
  const deliveryId = parsed.positionals[0];
  if (deliveryId === undefined)
    throw new CliArgumentError("The delivery identifier is missing.");
  const commandId = parsed.options.get("--command-id");
  return {
    ...(commandId === undefined ? {} : { commandId }),
    deliveryId,
    expectedMailboxRevision: readExpectedRevision(
      parsed.options.get("--expected-mailbox-revision"),
    ),
  };
};

const runSessionInboxAck = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const operation = context.dependencies.acknowledgeAttachedSessionDelivery;
    if (operation === undefined)
      throw new CliArgumentError(
        "Attached Session acknowledgement is unavailable.",
      );
    const result = yield* operation(parseSessionInboxAck(tokens));
    return writeNodeResult(result, context, (value) => ({
      command: "session.inbox.ack",
      result: summarizeInboxAck(value),
    }));
  });

const runSessionInbox = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "ack") return runSessionInboxAck(rest, context);
  if (subcommand === "check") return runSessionInboxCheck(rest, context);
  throw new CliArgumentError("Usage: maia session inbox <check|ack>");
};

const runSessionMessage = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand, ...rest] = tokens;
  if (subcommand === "send") return runSessionMessageSend(rest, context);
  throw new CliArgumentError("Usage: maia session message send");
};

const DISCOVERY_SUBCOMMANDS = ["adopt", "adopt-confirm", "history"] as const;

const isDiscoverySubcommand = (
  value: string | undefined,
): value is (typeof DISCOVERY_SUBCOMMANDS)[number] =>
  new Set<string | undefined>(DISCOVERY_SUBCOMMANDS).has(value);

const SESSION_USAGE =
  "Usage: maia session <adopt|adopt-confirm|archive|attach|create|diff|events|history|inbox|list|message|observe|resume|show|start|stop>";

/** History and adoption load with their first use, like a command family. */
const runSessionDiscovery = (
  subcommand: "adopt" | "adopt-confirm" | "history",
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.promise(() => import("../import/index.js")).pipe(
    Effect.flatMap((module) =>
      module.runSessionDiscoveryCommand(subcommand, tokens, context),
    ),
  );

const SESSION_SUBCOMMANDS = new Map<
  string,
  (tokens: readonly string[], context: CommandContext) => CommandEffect
>([
  ["agent-permission", runAgentPermissionCommand],
  ["archive", runSessionArchive],
  ["attach", runSessionAttach],
  ["create", runSessionCreate],
  ["diff", runSessionDiff],
  ["events", runSessionEvents],
  ["inbox", runSessionInbox],
  ["list", runSessionList],
  ["message", runSessionMessage],
  ["observe", runSessionObserve],
  ["relocate", runSessionRelocateCommand],
  ["resume", runSessionResume],
  ["show", runSessionShow],
  ["start", runSessionStart],
  ["stop", runSessionStop],
]);

export const runSessionCommand = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const [subcommand = "", ...rest] = tokens;
  if (isDiscoverySubcommand(subcommand))
    return runSessionDiscovery(subcommand, rest, context);
  if (subcommand === "spawn") {
    throw new CliArgumentError(
      "Session spawn is unavailable in the CLI; runtime qualification is incomplete.",
    );
  }
  const run = SESSION_SUBCOMMANDS.get(subcommand);
  if (run === undefined) throw new CliArgumentError(SESSION_USAGE);
  return run(rest, context);
};
