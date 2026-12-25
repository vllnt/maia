import type { Page } from "@playwright/test";

import {
  answer,
  fieldOf,
  isRecord,
  type Json,
  operationOf,
  OPERATIONS,
  type Refusal,
  refuse,
} from "../faked.ts";

/** What `fakePullRequests` saw: every `pr.*` call the page sent, in order. */
export type PullRequestFake = {
  readonly calls: () => readonly CodeHostCall[];
};

/**
 * Answers every `pr.*` call with what `resultOf` returns for it, or refuses
 * it when that returns a `Refusal`: the test Node runs no `gh`, so it cannot
 * read a pull request through the host. Any other request reaches the Node
 * unchanged.
 */
export const fakePullRequests = async (
  page: Page,
  resultOf: (call: CodeHostCall) => Json | { readonly refusal: Refusal },
): Promise<PullRequestFake> => {
  const calls: CodeHostCall[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (!operation?.method.startsWith("pr.")) {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    const call = { method: operation.method, parameters };
    calls.push(call);
    const result = resultOf(call);
    await ("refusal" in result && isRefusal(result.refusal)
      ? refuse(route, operation.messageId, result.refusal)
      : answer(route, operation.messageId, {
          method: operation.method,
          ...result,
        }));
  });
  return { calls: () => calls };
};

const isRefusal = (value: unknown): value is Refusal =>
  typeof fieldOf(value, "code") === "string" &&
  typeof fieldOf(value, "message") === "string" &&
  typeof fieldOf(value, "status") === "number";

/** One code host read the page sent: the operation and its parameters. */
export type CodeHostCall = {
  readonly method: string;
  readonly parameters: Json;
};

/** What `fakeCodeHost` saw: every code host read the page sent, in order. */
export type CodeHostFake = { readonly calls: () => readonly CodeHostCall[] };

/**
 * Answers every `workspace.code-host.*` read with what `resultOf` returns for
 * it: the test Node runs no `gh`, so it has no repository to read. The result
 * names the operation and the Workspace asked, as the Node's does. Any other
 * request reaches the Node unchanged. `resultOf` runs at each read, so a test
 * can change what the next one returns, or hold a read until it answers.
 */
export const fakeCodeHost = async (
  page: Page,
  resultOf: (call: CodeHostCall) => Json | Promise<Json>,
): Promise<CodeHostFake> => {
  const calls: CodeHostCall[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (!operation?.method.startsWith("workspace.code-host.")) {
      await route.fallback();
      return;
    }
    const parameters = isRecord(operation.parameters)
      ? operation.parameters
      : {};
    const call = { method: operation.method, parameters };
    calls.push(call);
    await answer(route, operation.messageId, {
      method: operation.method,
      workspaceId: parameters.workspaceId,
      ...(await resultOf(call)),
    });
  });
  return { calls: () => calls };
};

/**
 * Answers every `source-control.status` read with what `resultOf` returns:
 * the test Node runs no `gh`, so a spec lays the provider's state. It counts
 * the reads; any other request reaches the Node unchanged.
 */
export const fakeSourceControl = async (
  page: Page,
  resultOf: () => Json,
): Promise<{ readonly reads: () => number }> => {
  let reads = 0;
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "source-control.status") {
      await route.fallback();
      return;
    }
    reads += 1;
    await answer(route, operation.messageId, {
      method: operation.method,
      observedAt: new Date().toISOString(),
      ...resultOf(),
    });
  });
  return { reads: () => reads };
};

/**
 * Answers every `source-control.repositories.list` read with what
 * `resultOf` returns for its text: the test Node runs no `gh`. It records
 * the text of each read that reached it; any other request reaches the Node
 * unchanged.
 */
export const fakeGithubRepositories = async (
  page: Page,
  resultOf: (query: string | undefined) => Json,
): Promise<{ readonly queries: () => readonly (string | undefined)[] }> => {
  const queries: (string | undefined)[] = [];
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "source-control.repositories.list") {
      await route.fallback();
      return;
    }
    const query = fieldOf(operation.parameters, "query");
    const text = typeof query === "string" ? query : undefined;
    queries.push(text);
    await answer(route, operation.messageId, {
      method: operation.method,
      provider: "github",
      ...resultOf(text),
    });
  });
  return { queries: () => queries };
};
