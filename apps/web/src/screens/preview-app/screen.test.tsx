import board from "@maiaos/extensions/maia/board/extension.json";
import boardView from "@maiaos/extensions/maia/board/views/board.json";
import { Effect, Layer } from "effect";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { Connection, makeConnection } from "../../connection";
import {
  activeExtensions,
  ActiveExtensionsProvider,
  BOARD_EXTENSION,
  extensionOf,
  SHELL_EXTENSIONS,
  type ShellExtension,
} from "../../extensions";
import type { PreviewData } from "../../preview-shell";
import { PreviewStoreProvider } from "../../preview-shell/frame";
import {
  type Goal,
  type GoalSource,
  GoalSourceProvider,
} from "../../preview-shell/goals";
import { makeReadCache, readSnapshot } from "../../shell-data";
import {
  failedWith,
  fakePage,
  listed,
  projectRecord,
  type Sent,
} from "../../testing/fake-page";

import { AddressScreen, BoardScreen, TaskPanel } from "./screen";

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

  it("answers a task's address with the same fallback", () => {
    expect(
      renderedWith(
        activeExtensions(SHELL_EXTENSIONS, [BOARD_EXTENSION]),
        <AddressScreen address={TASK_ADDRESS} />,
      ),
    ).toContain("Nothing here");
  });

  it("shows the same fallback in a task's drawer", () => {
    expect(
      renderedWith(
        activeExtensions(SHELL_EXTENSIONS, [BOARD_EXTENSION]),
        <TaskPanel goalId="task_triage" workspaceId="workspace_one" />,
      ),
    ).toContain("Nothing here");
  });
});

/** A Workspace with no Project: the page reads its tasks from the goal source. */
const DATA: PreviewData = {
  conversations: {},
  picker: { effort: "High", model: "Model" },
  projects: [],
  usage: [],
};

/** A goal in `state`, titled after it. */
const goalIn = (state: Goal["state"]): Goal => ({
  activity: [],
  createdAt: AT,
  description: "",
  id: `task_${state}`,
  labels: [],
  needs: [],
  path: "goals",
  priority: "normal",
  projectId: "project_one",
  sessionIds: [],
  state,
  title: `A ${state} task`,
  updatedAt: AT,
});

const SOURCE: GoalSource = {
  boardOf: () => ({
    goals: [goalIn("triage"), goalIn("ready"), goalIn("completed")],
    now: AT,
    sessions: {},
  }),
  change: () => {
    // These tests read the page and send no change.
  },
  projectsOf: () => [],
};

/** `screen` rendered with these extensions active, over a Workspace with no Project. */
const renderedWith = (active: readonly ShellExtension[], screen: ReactNode) =>
  renderToStaticMarkup(
    <PreviewStoreProvider
      store={{
        data: DATA,
        drafts: { read: () => "", write: vi.fn() },
        openLauncher: vi.fn(),
        panelOpen: false,
        send: vi.fn(),
        togglePanel: vi.fn(),
      }}
    >
      <GoalSourceProvider source={SOURCE}>
        <ActiveExtensionsProvider active={active}>
          {screen}
        </ActiveExtensionsProvider>
      </GoalSourceProvider>
    </PreviewStoreProvider>,
  );

/** The address of the triage task's page. */
const TASK_ADDRESS = "/preview/w/workspace_one/tasks/task_triage";

/** The Tasks page with these extensions active, and the lane headings it shows. */
const tasksPageWith = (active: readonly ShellExtension[]) => {
  const html = renderedWith(
    active,
    <BoardScreen query={new URLSearchParams()} workspaceId="workspace_one" />,
  );
  return {
    html,
    lanes: [...html.matchAll(/<h2 aria-label="([^"]+)"/gu)].map(
      ([, label]) => label,
    ),
  };
};

/** The Board's view declaring `lanes` and no other lane, in that order. */
const viewWith = (lanes: readonly string[]) => {
  const keys = lanes.map((lane) => `lane-${lane}`);
  return {
    ...boardView,
    elements: {
      ...Object.fromEntries(
        Object.entries(boardView.elements).filter(([key]) =>
          keys.includes(key),
        ),
      ),
      board: { ...boardView.elements.board, children: keys },
    },
  };
};

describe("the Tasks page follows the Board's declaration", () => {
  it("opens a task's page by its address while the Board is on", () => {
    const page = renderedWith(
      SHELL_EXTENSIONS,
      <AddressScreen address={TASK_ADDRESS} />,
    );
    expect(page).toContain("A triage task");
    expect(page).not.toContain("Nothing here");
  });

  it("shows the lanes the declared view names, in its order", () => {
    expect(tasksPageWith(SHELL_EXTENSIONS).lanes).toEqual([
      "Triage, 1",
      "Backlog, 1",
      "Done, 1",
    ]);
    expect(
      tasksPageWith([
        extensionOf(board, {
          "views/board.json": viewWith(["done", "triage"]),
        }),
      ]).lanes,
    ).toEqual(["Done, 1", "Triage, 1"]);
  });

  it("stays when the declaration renames the view, and goes when it drops the view", () => {
    expect(
      tasksPageWith([
        extensionOf(
          { ...board, views: ["views/tasks.json"] },
          { "views/tasks.json": boardView },
        ),
      ]).lanes,
    ).toEqual(["Triage, 1", "Backlog, 1", "Done, 1"]);
    const dropped = tasksPageWith([
      extensionOf({ ...board, views: [] }, { "views/board.json": boardView }),
    ]);
    expect(dropped.lanes).toEqual([]);
    expect(dropped.html).toContain("Nothing here");
  });
});
