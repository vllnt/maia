import { EXECUTOR_IDS } from "@maiaos/sdk";
import { type Page, test } from "@playwright/test";

import { answer, operationOf } from "../../../codex/faked.ts";
import {
  type CodeHostCall,
  fakePullRequests,
} from "../../../codex/faked/code-host.ts";
import { layNodeStatus } from "../../../codex/faked/lay.ts";
import { nodeClientOf } from "../../../stack/node.ts";
import { rightPanel, stackOf } from "../../layout/shell.ts";

/**
 * What the Session tab specs share: a worktree Session of the seeded Node
 * with its pull request, children and host name laid over the page, and the
 * tab's own locators.
 */

type Json = Record<string, unknown>;

export const AT = "2026-12-01T10:00:00.000Z";
export const HOST_NAME = "build-box";
export const REPOSITORY = "example/app";

const pullRequestOf = (sessionId: string): Json => ({
  link: {
    allowedAuthors: [],
    createdAt: AT,
    linkId: "prlink_tab21",
    number: 21,
    repository: REPOSITORY,
    revision: "1",
    sessionId,
    updatedAt: AT,
    watching: false,
  },
  summary: {
    checks: "passing",
    draft: false,
    observedAt: AT,
    state: "open",
    title: "Show the Session tab",
    updatedAt: AT,
    url: `https://github.com/${REPOSITORY}/pull/21`,
  },
  wakes: { delivered: 0, skipped: 0 },
});

const parentOf = (parameters: unknown): unknown =>
  typeof parameters === "object" && parameters !== null
    ? Reflect.get(parameters, "parentSessionId")
    : undefined;

const statesOf = (parameters: unknown): readonly unknown[] =>
  [
    typeof parameters === "object" && parameters !== null
      ? Reflect.get(parameters, "states")
      : undefined,
  ].flat();

/** A child of `parent` as `session.list` lists it, `minutes` old. */
const childOf = (
  parent: Json,
  minutes: number,
  fields: { readonly state: string; readonly title: string },
): Json => {
  const { executor: _executor, worktree: _worktree, ...record } = parent;
  return {
    ...record,
    createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    id: `session_tab_child_${String(minutes)}`,
    parentSessionId: parent.id,
    ...fields,
  };
};

/** One running child and eleven earlier ones, laid over `session.list` for the Session's children. */
const layChildren = (page: Page, parent: Json) =>
  page.route("**/panel/api/operations", async (route) => {
    const operation = operationOf(route);
    if (
      operation?.method !== "session.list" ||
      parentOf(operation.parameters) !== parent.id
    ) {
      await route.fallback();
      return;
    }
    // The tab asks for the running children and the earlier ones apart, by state.
    const running = statesOf(operation.parameters).includes("running");
    await answer(route, operation.messageId, {
      items: running
        ? [childOf(parent, 1, { state: "running", title: "Running child" })]
        : Array.from({ length: 11 }, (_, index) =>
            childOf(parent, 12 - index, {
              state: "stopped",
              title: `Earlier child ${String(index + 1)}`,
            }),
          ),
      method: "session.list",
    });
  });

/** A new worktree Session in Docs on the seeded Node, named `title`. */
export const worktreeSession = async (key: string, title: string) => {
  const stack = await stackOf();
  const client = await nodeClientOf(stack.node.root);
  const { session } = await client.createSession(
    {
      commandId: `command_web_tab_${key}`,
      executor: EXECUTOR_IDS.codex,
      expectedRevision: "0",
      title,
      tools: ["inbox", "secrets"],
      workspaceId: stack.seeded.workspaces.docs,
      worktree: { baseRef: "main" },
    },
    { messageId: `request_web_tab_create_${key}` },
  );
  return session;
};

/** A worktree Session on the Node, with its pull request, children and host name laid over the page. */
export const tabSession = async (page: Page) => {
  const key = `${test.info().project.name}_${String(Date.now())}`;
  const session = await worktreeSession(key, `Session tab of ${key}`);
  await fakePullRequests(page, ({ parameters }: CodeHostCall) => ({
    sessionId: parameters.sessionId,
    statuses:
      parameters.sessionId === session.id ? [pullRequestOf(session.id)] : [],
  }));
  await layChildren(page, session);
  await layNodeStatus(page, { hostName: HOST_NAME });
  return session;
};

export const sessionTab = (page: Page) =>
  rightPanel(page).getByRole("tab", { exact: true, name: "Session" });

export const tabPanel = (page: Page) =>
  page.getByRole("tabpanel", { name: /^Session$/u });

export const shoot = async (page: Page, name: string) => {
  const path = test.info().outputPath(`${name}.png`);
  await page.screenshot({ path });
  await test.info().attach(name, { contentType: "image/png", path });
};
