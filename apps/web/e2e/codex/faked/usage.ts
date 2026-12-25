import type { Page, Route } from "@playwright/test";

import {
  answer,
  fieldOf,
  isRecord,
  type Json,
  operationOf,
  OPERATIONS,
} from "../faked.ts";

/** What `fakeUsage` reports: the count of answers it laid windows over. */
export type UsageFake = { readonly answers: () => number };

/** The windows to lay over the usage of one account. */
type Laid = { readonly account: string; readonly windows: readonly Json[] };

/**
 * Answers `connection.usage.show` with the Node's own answer and the windows
 * laid over the usage of the account they name. Any other account's answer goes
 * on unchanged. Returns true when it laid the windows.
 */
const lay = async (
  route: Route,
  messageId: unknown,
  { account, windows }: Laid,
) => {
  const response = await route.fetch();
  const body: unknown = await response.json();
  const result = fieldOf(fieldOf(body, "payload"), "result");
  const connection = fieldOf(result, "connection");
  if (
    !isRecord(result) ||
    !isRecord(connection) ||
    connection.name !== account
  ) {
    await route.fulfill({ response });
    return false;
  }
  await answer(route, messageId, {
    ...result,
    connection: {
      ...connection,
      usage: { checkedAt: new Date().toISOString(), windows },
    },
  });
  return true;
};

/**
 * Lays windows over the answer to `connection.usage.show` for the account
 * named `account`. The test Node reads no vendor, so it has no window to give:
 * its own answer names the account and says its usage was not read. This keeps
 * the Node's record and replaces the usage alone. Every other account and each
 * other request reaches the Node unchanged. `windows` runs at each answer, so a
 * test can change what the next read returns.
 */
export const fakeUsage = async (
  page: Page,
  account: string,
  windows: () => readonly Json[],
): Promise<UsageFake> => {
  let answers = 0;
  await page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "connection.usage.show") {
      await route.fallback();
      return;
    }
    if (await lay(route, operation.messageId, { account, windows: windows() }))
      answers += 1;
  });
  return { answers: () => answers };
};
