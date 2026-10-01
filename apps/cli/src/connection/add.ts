import type { Connection } from "@maiaos/sdk";
import { Effect } from "effect";

import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import { writeSuccess } from "../command-line/output.js";
import { newCliIdentifier } from "../local-node/client.js";

import { readConnectionAdd } from "./input.js";
import { runVendorLogin } from "./login.js";
import { redactConnection } from "./output.js";
import {
  callNode,
  ConnectionNodeError,
  findConnectionByName,
} from "./resolve.js";

type AddInput = ReturnType<typeof readConnectionAdd>;

const createAccount = (context: CommandContext, input: AddInput) =>
  callNode(context.dependencies.createConnection, (create) =>
    create({
      commandId: newCliIdentifier("command"),
      configRootKind: "maia-managed",
      executor: input.executor,
      name: input.name,
      ...(input.maxConcurrentSessions === undefined
        ? {}
        : { maxConcurrentSessions: input.maxConcurrentSessions }),
    }),
  ).pipe(Effect.map((result) => result.connection));

/** Maia reuses an existing account when it can take this vendor's sign-in. */
const requireSignable = (connection: Connection, input: AddInput) => {
  if (connection.executor !== input.executor)
    return Effect.fail(
      new CliArgumentError(
        `'${input.name}' is a ${connection.executor} account.`,
      ),
    );
  if (connection.state !== "enabled")
    return Effect.fail(
      new CliArgumentError(
        `Enable '${input.name}' first: maia connection enable ${input.name}.`,
      ),
    );
  if (connection.configRoot.kind !== "maia-managed")
    return Effect.fail(
      new CliArgumentError(
        `'${input.name}' uses your normal vendor login; sign in with the vendor CLI itself.`,
      ),
    );
  return Effect.succeed(connection);
};

/** The vendor's own sign-in, run in this terminal for the account's private root. */
const signIn = (
  context: CommandContext,
  connection: Connection,
  input: AddInput,
) =>
  Effect.tryPromise({
    catch: () => new Error("The vendor sign-in could not start."),
    try: () =>
      (context.dependencies.runVendorLogin ?? runVendorLogin)(connection, {
        deviceCode: input.deviceCode,
      }),
  }).pipe(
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
const firstUsage = (context: CommandContext, connection: Connection) =>
  connection.executor === "codex-cli"
    ? callNode(context.dependencies.showConnectionUsage, (show) =>
        show({ connectionId: connection.connectionId, refresh: true }),
      ).pipe(
        Effect.map((result) => result.connection),
        Effect.orElseSucceed(() => connection),
      )
    : Effect.succeed(connection);

const parseAdd = (tokens: readonly string[]) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("Invalid connection input."),
    try: () => readConnectionAdd(tokens),
  });

const writeAdded = (context: CommandContext, connection: Connection) => {
  writeSuccess(
    {
      command: "connection.add",
      result: {
        connection: redactConnection(connection),
        method: "connection.add",
      },
    },
    context.json,
    context.io,
  );
  return 0;
};

/**
 * `maia connection add <claude|codex> --name <name>`: creates the account when
 * the name is new, signs it in with the vendor's own login, and shows it.
 * Running it again for the same name signs that account in again.
 */
export const addConnection = (
  tokens: readonly string[],
  context: CommandContext,
) =>
  Effect.gen(function* () {
    const input = yield* parseAdd(tokens);
    const existing = yield* findConnectionByName(context, input.name);
    const connection = yield* requireSignable(
      existing ?? (yield* createAccount(context, input)),
      input,
    );
    yield* signIn(context, connection, input);
    return writeAdded(context, yield* firstUsage(context, connection));
  });
