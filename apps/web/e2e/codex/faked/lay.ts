import type { Page } from "@playwright/test";

import {
  answer,
  fieldOf,
  isRecord,
  type Json,
  operationOf,
  OPERATIONS,
} from "../faked.ts";

/**
 * Lays `fields` over one Session in each `session.list` answer, for a state
 * the test Node does not hold on its own, such as a recovery. Every other
 * request reaches the Node unchanged.
 */
export const laySession = (page: Page, sessionId: string, fields: Json) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "session.list") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    const items = fieldOf(result, "items");
    if (!isRecord(result) || !Array.isArray(items)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, {
      ...result,
      items: items.map((item: unknown) =>
        isRecord(item) && item.id === sessionId ? { ...item, ...fields } : item,
      ),
    });
  });

/**
 * Lays `fields` over each `node.status` answer, for a Node the test Node is
 * not, such as a dev worktree's. Every other request reaches the Node
 * unchanged.
 */
export const layNodeStatus = (page: Page, fields: Json) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "node.status") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    if (!isRecord(result)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, { ...result, ...fields });
  });

/**
 * A machine with room to spare, which reports no incident: laid as the
 * test Node's `hostHealth`, it keeps the bell's machine rows out of a test,
 * whatever the host that runs the suite holds.
 */
export const calmHost = () => ({
  cpuCores: 8,
  diskFreeGib: 80,
  diskFreePercent: 80,
  diskTotalGib: 100,
  loadPerCpu: 0.25,
  memoryAvailableGib: 20,
  memoryAvailablePercent: 62.5,
  memoryTotalGib: 32,
  observedAt: new Date().toISOString(),
  pressure: { level: "ok", resources: [] },
});

/**
 * Keeps one Session's items alone in each `inbox.list` answer, so a test
 * counts that Session's items on the shared Node, whatever other tests left
 * open. Every other request reaches the Node unchanged.
 */
export const keepInboxOf = (page: Page, sessionId: string) =>
  page.route(OPERATIONS, async (route) => {
    const operation = operationOf(route);
    if (operation?.method !== "inbox.list") {
      await route.fallback();
      return;
    }
    const response = await route.fetch();
    const body: unknown = await response.json();
    const result = fieldOf(fieldOf(body, "payload"), "result");
    const items = fieldOf(result, "items");
    if (!isRecord(result) || !Array.isArray(items)) {
      await route.fulfill({ response });
      return;
    }
    await answer(route, operation.messageId, {
      ...result,
      items: items.filter(
        (item: unknown) => fieldOf(item, "sessionId") === sessionId,
      ),
    });
  });

/**
 * Fails one Session with `failure`, for a failure the test Node does not
 * reach on its own, such as `saturated`. The record takes the `failed` state
 * too: the Node gives a failure to a failed Session alone.
 */
export const layFailure = (page: Page, sessionId: string, failure: Json) =>
  laySession(page, sessionId, { failure, state: "failed" });
