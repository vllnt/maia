import { Effect, Layer } from "effect";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Connection, makeConnection } from "../connection";
import {
  activeExtensions,
  ActiveExtensionsProvider,
  BOARD_EXTENSION,
  SHELL_EXTENSIONS,
} from "../extensions";
import { makeReadCache, readSnapshot } from "../shell-data";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
} from "../testing/fake-page";

import { BoardScreen } from "./screen";

const AT = "2026-11-23T08:00:00.000Z";

/** A task as `board.task.list` answers it. */
const taskOf = (id: string, state: string, title: string) => ({
  author: { id: "actor_operator", kind: "person" },
  createdAt: AT,
  id,
  labels: [],
  ownedBy: "board",
  path: "goals",
  priority: "normal",
  revision: "1",
  schemaVersion: "maia.board/v1",
  state,
  title,
  updatedAt: AT,
  workspaceId: "workspace_one",
});

/** The tasks the Node's board holds. */
const TASKS = [
  taskOf("task_one", "ready", "Fix the login."),
  taskOf("task_two", "cancelled", "Drop the form."),
];

/** The operation one request the page sent names. */
const methodOf = (sent: Sent): string => {
  const request: unknown = JSON.parse(sent.body);
  const payload: unknown =
    typeof request === "object" && request !== null
      ? Reflect.get(request, "payload")
      : undefined;
  return typeof payload === "object" && payload !== null
    ? String(Reflect.get(payload, "method"))
    : "";
};

/** A Node with one Project, its one Workspace and that Workspace's board; it holds nothing else. */
const node = (sent: Sent): Response => {
  switch (methodOf(sent)) {
    case "project.list":
      return listed(sent, "project.list", [
        projectRecord("project_one", "One"),
      ]);
    case "workspace.list":
      return listed(sent, "workspace.list", [
        {
          createdAt: AT,
          id: "workspace_one",
          kind: "local-main",
          name: "main",
          projectId: "project_one",
          revision: "1",
          schemaVersion: 1,
          state: "ready",
          updatedAt: AT,
        },
      ]);
    case "board.task.list":
      return listed(sent, "board.task.list", TASKS);
    case "session.list":
      return listed(sent, "session.list", []);
    default:
      return failedWith(sent, { code: "not_found", message: "None." }, 404);
  }
};

/** The board tasks the shell's read takes from the Node through the SDK, and the board operations it sent. */
const readBoards = async () => {
  const page = fakePage(node);
  const live = await Effect.runPromise(
    readSnapshot(makeReadCache()).pipe(
      Effect.provide(Layer.succeed(Connection, makeConnection(page.platform))),
    ),
  );
  return {
    operations: [...new Set(page.sent.map(methodOf))].filter((name) =>
      name.startsWith("board."),
    ),
    tasks: (live.boards ?? []).flatMap(({ tasks }) => tasks),
  };
};

describe("the Board extension turned off", () => {
  it("falls back on the Tasks page, while the shell reads the Node's board tasks through the SDK as it does with the extension on", async () => {
    const on = await readBoards();
    const page = renderToStaticMarkup(
      <ActiveExtensionsProvider
        active={activeExtensions(SHELL_EXTENSIONS, [BOARD_EXTENSION])}
      >
        <BoardScreen
          query={new URLSearchParams()}
          workspaceId="workspace_one"
        />
      </ActiveExtensionsProvider>,
    );
    const off = await readBoards();
    expect(page).toContain("Nothing here");
    expect(off.tasks).toEqual(TASKS);
    expect(off).toEqual(on);
    expect(off.operations).toEqual(["board.task.list"]);
  });
});
