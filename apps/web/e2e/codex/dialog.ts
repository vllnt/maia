/**
 * TEST INFRASTRUCTURE. What the New Session specs share: the dialog and its
 * opener, the requests the page sends to the Node, and the count of Sessions
 * the Node holds.
 */
import { expect, type Page, type Response } from "@playwright/test";

import { sidebarOf } from "../stack/page.ts";
import type { Stack } from "../stack/stack.ts";

const OPERATIONS = "/panel/api/operations";

export const dialogOf = (page: Page) =>
  page.getByRole("dialog", { name: "New Session" });

export const headerPlus = (page: Page) =>
  sidebarOf(page).getByRole("button", { exact: true, name: "New Session" });

/** The operation a request to the Node calls, read from its body. */
const methodOf = (body: null | string): string =>
  /"method":"([a-z.]+)"/u.exec(body ?? "")?.[1] ?? "";

/** What the page asked of the Node, in order: each operation with its answer's status and its command ID. */
export type Asked = {
  readonly commandId?: string;
  readonly method: string;
  readonly status: number;
};

/** Follows every answer of the Node to the page. */
export const followRequests = (page: Page) => {
  const asked: Asked[] = [];
  page.on("response", (response) => {
    if (!response.url().endsWith(OPERATIONS)) return;
    const body = response.request().postData();
    const commandId = /"commandId":"([a-z0-9_]+)"/u.exec(body ?? "")?.[1];
    asked.push({
      ...(commandId === undefined ? {} : { commandId }),
      method: methodOf(body),
      status: response.status(),
    });
  });
  return asked;
};

/** The requests of one operation among those the page asked. */
export const askedOf = (asked: readonly Asked[], method: string) =>
  asked.filter((request) => request.method === method);

/** The Node's refusals among what the page asked: each as `<status> <operation>`. */
export const refusalsOf = (asked: readonly Asked[]) =>
  asked
    .filter(({ status }) => status >= 400)
    .map(({ method, status }) => `${String(status)} ${method}`);

/**
 * The console errors other than the browser's line for each refusal the test
 * expects. Each refusal must be one of `expected`, and the browser logs one
 * line per refusal; nothing else may appear.
 */
export const unexpected = (
  errors: readonly string[],
  asked: readonly Asked[],
  expected: readonly string[],
) => {
  const refusals = refusalsOf(asked);
  expect(refusals.filter((refusal) => !expected.includes(refusal))).toEqual([]);
  const logged =
    /^Failed to load resource: the server responded with a status of (\d{3}) .*\/panel\/api\/operations\)$/u;
  const rest = errors.filter((error) => !logged.test(error));
  expect(errors.length - rest.length).toBe(refusals.length);
  return rest;
};

/** Waits for the Node's answer to one operation. */
export const answerTo = (page: Page, method: string): Promise<Response> =>
  page.waitForResponse(
    (response) =>
      response.url().endsWith(OPERATIONS) &&
      methodOf(response.request().postData()) === method,
  );

/** The id of the Session the Node created, from its answer to `session.create`. */
export const createdId = async (answer: Promise<Response>) => {
  const response = await answer;
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    readonly payload: { readonly result: { readonly session: { id: string } } };
  };
  return body.payload.result.session.id;
};

/** The count of the Sessions the Node holds in a Project, read with the test's own client. */
export const sessionCount = async ({ node }: Stack, projectId: string) => {
  const { items } = await node.client.listSessions(
    { limit: 100, projectId },
    { messageId: "request_web_session_count" },
  );
  return items.length;
};
