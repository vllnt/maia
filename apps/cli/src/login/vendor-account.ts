import { type Connection, EXECUTOR_IDS } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  writeSuccess,
} from "../command-line/index.js";
import {
  callNode,
  ConnectionNodeError,
  findConnectionByName,
  formatConnectionResult,
  redactConnection,
  redactConnectionResult,
  runVendorLogin,
} from "../connection/index.js";
import { newCliIdentifier } from "../local-node/index.js";

import { safeLoginError } from "./failure.js";
import { nextFreeName, type VendorLoginInput } from "./vendor-input.js";

const allAccounts = (context: CommandContext) =>
  callNode(context.dependencies.listConnections, (list) =>
    list({ limit: 100 }),
  );

/** The account's name: the one given, or the next free `<vendor>-<n>`. */
const accountName = (context: CommandContext, input: VendorLoginInput) =>
  input.name === undefined
    ? allAccounts(context).pipe(
        Effect.map((result) =>
          nextFreeName(
            input.vendor,
            new Set(result.items.map((item) => item.name)),
          ),
        ),
      )
    : Effect.succeed(input.name);

const createAccount = (
  context: CommandContext,
  input: VendorLoginInput,
  name: string,
) =>
  callNode(context.dependencies.createConnection, (create) =>
    Effect.flatMap(newCliIdentifier("command"), (commandId) =>
      create({
        commandId,
        configRootKind: "maia-managed",
        executor: input.executor,
        name,
        ...(input.maxConcurrentSessions === undefined
          ? {}
          : { maxConcurrentSessions: input.maxConcurrentSessions }),
      }),
    ),
  ).pipe(Effect.map((result) => result.connection));

/** Maia reuses an account with this name when it can take this vendor's sign-in. */
const requireSignable = (connection: Connection, input: VendorLoginInput) => {
  if (connection.executor !== input.executor)
    return Effect.fail(
      new CliArgumentError(
        `'${connection.name}' is a ${connection.executor} account.`,
      ),
    );
  if (connection.state !== "enabled")
    return Effect.fail(
      new CliArgumentError(
        `Enable '${connection.name}' first: maia connection enable ${connection.name}.`,
      ),
    );
  return connection.configRoot.kind === "maia-managed"
    ? Effect.succeed(connection)
    : Effect.fail(
        new CliArgumentError(
          `'${connection.name}' uses your normal ${input.vendor} login; it is already signed in through the ${input.vendor} CLI.`,
        ),
      );
};

/** The named account, created on first use, ready for a sign-in. */
const signableAccount = (context: CommandContext, input: VendorLoginInput) =>
  Effect.gen(function* () {
    const name = yield* accountName(context, input);
    const existing = yield* findConnectionByName(context, name);
    return yield* requireSignable(
      existing ?? (yield* createAccount(context, input, name)),
      input,
    );
  });

const vendorSignIn = (
  context: CommandContext,
  connection: Connection,
  input: VendorLoginInput,
) =>
  Effect.suspend(() =>
    (context.dependencies.runVendorLogin ?? runVendorLogin)(connection, {
      deviceCode: input.deviceCode,
    }),
  ).pipe(
    Effect.catchDefect(Effect.fail),
    Effect.mapError(() =>
      safeLoginError("The vendor sign-in could not start."),
    ),
    Effect.flatMap((status) =>
      status === 0
        ? Effect.void
        : Effect.fail(
            new ConnectionNodeError({
              code: "login_failed",
              message: `The ${connection.executor} sign-in exited with status ${String(status)}.`,
              retryable: true,
            }),
          ),
    ),
  );

/** Codex answers usage right away; Claude reports it from its first Session. */
const freshUsage = (context: CommandContext, connection: Connection) =>
  connection.executor === EXECUTOR_IDS.codex
    ? callNode(context.dependencies.showConnectionUsage, (show) =>
        show({ connectionId: connection.connectionId, refresh: true }),
      ).pipe(
        Effect.map((result) => result.connection),
        Effect.orElseSucceed(() => connection),
      )
    : Effect.succeed(connection);

/** Signs the account in with the vendor's own login, in this terminal. */
export const signInHere = (context: CommandContext, input: VendorLoginInput) =>
  Effect.gen(function* () {
    const connection = yield* signableAccount(context, input);
    yield* vendorSignIn(context, connection, input);
    return yield* freshUsage(context, connection);
  });

export const writeSignedIn = (
  context: CommandContext,
  connection: Connection,
) => {
  writeSuccess(
    {
      command: "connection.login",
      result: {
        connection: redactConnection(connection),
        method: "connection.login",
      },
    },
    context,
    formatConnectionResult,
  );
  return 0;
};

/** The Node's device-code sign-in of the account, under a fresh command ID. */
const startDeviceCodeLogin = (
  context: CommandContext,
  connection: Connection,
) =>
  callNode(context.dependencies.startConnectionLogin, (start) =>
    Effect.flatMap(newCliIdentifier("command"), (commandId) =>
      start({
        commandId,
        connectionId: connection.connectionId,
        expectedRevision: connection.revision,
        flow: "device-code",
      }),
    ),
  );

/**
 * Without a terminal (an agent, a script), the Node starts a Codex device-code
 * sign-in and keeps it alive; the caller shows the link and code to a person.
 */
export const signInThroughNode = (
  context: CommandContext,
  input: VendorLoginInput,
) =>
  Effect.gen(function* () {
    if (input.executor !== EXECUTOR_IDS.codex)
      return yield* Effect.fail(
        new CliArgumentError(
          "Claude Code signs in from a terminal: run 'maia login claude' in one.",
        ),
      );
    const connection = yield* signableAccount(context, input);
    const started = yield* startDeviceCodeLogin(context, connection);
    writeSuccess(
      { command: started.method, result: redactConnectionResult(started) },
      context,
      formatConnectionResult,
    );
    return 0;
  });
