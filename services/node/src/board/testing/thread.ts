import { Effect } from "effect";

import type { BoardCaller } from "../contract/index.js";
import type { BoardStore } from "../store/index.js";

import {
  boardDatabase,
  boardStore,
  expectMethod,
  OPERATOR,
  send,
  WORKSPACE,
} from "./store.js";

const opened: (() => void)[] = [];

/** Closes every database `setup` opened; each test file runs it after each test. */
export const closeOpened = (): void => {
  opened.splice(0).forEach((close) => {
    close();
  });
};

export const setup = () => {
  const fixture = boardDatabase();
  opened.push(fixture.close);
  return { ...fixture, store: boardStore(fixture.database, "a") };
};

let commands = 0;
export const command = (): string => {
  commands += 1;
  return `command_${String(commands)}`;
};

export type Labels = readonly {
  readonly key: string;
  readonly value: string;
}[];

export const post = (
  store: BoardStore,
  input: {
    readonly as?: string;
    readonly caller?: BoardCaller;
    readonly commandId?: string;
    readonly labels?: Labels;
    readonly path?: string;
    readonly text?: string;
    readonly workspaceId?: string;
  } = {},
) =>
  send(store, input.caller ?? OPERATOR, {
    method: "board.message.post",
    parameters: {
      ...(input.as === undefined ? {} : { as: input.as }),
      commandId: input.commandId ?? command(),
      ...(input.labels === undefined ? {} : { labels: input.labels }),
      path: input.path ?? "dev",
      text: input.text ?? "Plan the release.",
      workspaceId: input.workspaceId ?? WORKSPACE,
    },
  });

export const posted = (
  store: BoardStore,
  input: Parameters<typeof post>[1] = {},
) =>
  Effect.map(post(store, input), (result) =>
    expectMethod(result, "board.message.post"),
  );

export const reply = (
  store: BoardStore,
  threadId: string,
  input: {
    readonly as?: string;
    readonly caller?: BoardCaller;
    readonly commandId?: string;
    readonly labels?: Labels;
    readonly text?: string;
  } = {},
) =>
  send(store, input.caller ?? OPERATOR, {
    method: "board.message.reply",
    parameters: {
      ...(input.as === undefined ? {} : { as: input.as }),
      commandId: input.commandId ?? command(),
      ...(input.labels === undefined ? {} : { labels: input.labels }),
      text: input.text ?? "Ship on Friday.",
      threadId,
    },
  });

export const replied = (
  store: BoardStore,
  threadId: string,
  input: Parameters<typeof reply>[2] = {},
) =>
  Effect.map(reply(store, threadId, input), (result) =>
    expectMethod(result, "board.message.reply"),
  );

export const readPath = (
  store: BoardStore,
  input: {
    readonly afterCursor?: string;
    readonly as?: string;
    readonly caller?: BoardCaller;
    readonly limit?: number;
    readonly path: string;
    readonly workspaceId?: string;
  },
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.path.read",
      parameters: {
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
        ...(input.as === undefined ? {} : { as: input.as }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        path: input.path,
        workspaceId: input.workspaceId ?? WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.path.read"),
  );

export const showThread = (
  store: BoardStore,
  threadId: string,
  input: {
    readonly afterCursor?: string;
    readonly as?: string;
    readonly caller?: BoardCaller;
    readonly limit?: number;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.thread.show",
      parameters: {
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
        ...(input.as === undefined ? {} : { as: input.as }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        threadId,
      },
    }),
    (result) => expectMethod(result, "board.thread.show"),
  );

export const showTask = (
  store: BoardStore,
  taskId: string,
  input: {
    readonly afterCursor?: string;
    readonly caller?: BoardCaller;
    readonly limit?: number;
  } = {},
) =>
  Effect.map(
    send(store, input.caller ?? OPERATOR, {
      method: "board.task.show",
      parameters: {
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
        ...(input.limit === undefined ? {} : { limit: input.limit }),
        taskId,
      },
    }),
    (result) => expectMethod(result, "board.task.show"),
  );

export const createTask = (store: BoardStore, path = "dev") =>
  Effect.map(
    send(store, OPERATOR, {
      method: "board.task.create",
      parameters: {
        commandId: command(),
        path,
        text: "Fix the login.",
        workspaceId: WORKSPACE,
      },
    }),
    (result) => expectMethod(result, "board.task.create").task,
  );

export const count = (
  fixture: ReturnType<typeof setup>,
  table: "board_messages" | "board_threads" | "boards" | "command_receipts",
): number =>
  Number(
    (
      fixture.database
        .prepare(`SELECT count(*) AS total FROM ${table}`)
        .get() as { total: bigint | number }
    ).total,
  );

export const person = { id: "actor_local_user", kind: "person" } as const;

/** Every page of a paged read, first to last; a read that never ends stops at `maxPages`. */
export const readPages = <
  TPage extends { readonly nextCursor?: string },
  TError,
>(
  readPage: (cursor: string | undefined) => Effect.Effect<TPage, TError>,
  maxPages = 10,
): Effect.Effect<readonly TPage[], TError> => {
  const from = (
    cursor: string | undefined,
    seen: readonly TPage[],
  ): Effect.Effect<readonly TPage[], TError> =>
    Effect.flatMap(readPage(cursor), (page) => {
      const pages = [...seen, page];
      return page.nextCursor === undefined || pages.length >= maxPages
        ? Effect.succeed(pages)
        : from(page.nextCursor, pages);
    });
  return from(undefined, []);
};
