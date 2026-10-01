import type { Connection, ProtocolError } from "@maiaos/sdk";
import { Effect } from "effect";

import { CliArgumentError } from "../command-line/arguments.js";
import type { CommandContext } from "../command-line/context.js";
import type { CliNodeResult } from "../local-node/client.js";

const PAGE_SIZE = 100;
const MAXIMUM_PAGES = 10;

/** A Node answered with an error; the command reports it as-is. */
export class ConnectionNodeError extends Error {
  constructor(readonly error: ProtocolError) {
    super(error.message);
    this.name = "ConnectionNodeError";
  }
}

/** Runs one SDK-backed client call and unwraps its result. */
export const callNode = <TOperation, TValue>(
  operation: TOperation | undefined,
  run: (operation: TOperation) => Promise<CliNodeResult<TValue>>,
): Effect.Effect<TValue, ConnectionNodeError | Error> =>
  operation === undefined
    ? Effect.fail(new Error("Missing connection client."))
    : Effect.tryPromise({
        catch: () => new Error("Connection request failed."),
        try: () => run(operation),
      }).pipe(
        Effect.flatMap((result) =>
          result.ok
            ? Effect.succeed(result.value)
            : Effect.fail(new ConnectionNodeError(result.error)),
        ),
      );

/** Ids contain an underscore (`connection_…`); names never do. */
export const isConnectionId = (value: string): boolean => value.includes("_");

type SearchPosition = {
  readonly afterCursor?: string;
  readonly name: string;
  readonly page: number;
};

const searchPage = (
  context: CommandContext,
  { afterCursor, name, page }: SearchPosition,
): Effect.Effect<Connection | undefined, ConnectionNodeError | Error> =>
  callNode(context.dependencies.listConnections, (list) =>
    list({
      limit: PAGE_SIZE,
      ...(afterCursor === undefined ? {} : { afterCursor }),
    }),
  ).pipe(
    Effect.flatMap((result) => {
      const found = result.items.find((item) => item.name === name);
      if (found !== undefined || result.nextCursor === undefined)
        return Effect.succeed(found);
      return page + 1 >= MAXIMUM_PAGES
        ? Effect.succeed(found)
        : searchPage(context, {
            afterCursor: result.nextCursor,
            name,
            page: page + 1,
          });
    }),
  );

/** The account with this exact name, if the Node has one. */
export const findConnectionByName = (context: CommandContext, name: string) =>
  searchPage(context, { name, page: 0 });

/** Turns a name into the account's exact id; an id passes through. */
export const resolveConnectionId = (
  context: CommandContext,
  value: string,
): Effect.Effect<string, CliArgumentError | ConnectionNodeError | Error> =>
  isConnectionId(value)
    ? Effect.succeed(value)
    : findConnectionByName(context, value).pipe(
        Effect.flatMap((found) =>
          found === undefined
            ? Effect.fail(
                new CliArgumentError(
                  `No connection is named '${value}'. Run 'maia connection list'.`,
                ),
              )
            : Effect.succeed(found.connectionId),
        ),
      );
