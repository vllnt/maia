import { type Route, test } from "@playwright/test";

/** The pieces the approval specs share: JSON helpers, a fixed clock, one receipt, and a read of the Node's own answer. */

export type Json = Readonly<Record<string, unknown>>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null;

export const fieldOf = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

export const OPERATIONS = "**/panel/api/operations";
const NOW = Date.now();
export const iso = (offset: number) => new Date(NOW + offset).toISOString();
export const MINUTE = 60_000;
export const DIGEST = `sha256:${"a".repeat(64)}`;
export const VIEWER = "actor_local_user";

export const receiptOf = (
  commandId: unknown,
  method: string,
  target: { readonly id: string; readonly type: string },
): Json => ({
  actorId: VIEWER,
  aggregateRevision: "2",
  commandId,
  createdAt: iso(0),
  eventCursor: "1",
  method,
  receiptId: `receipt_${target.id}`,
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: iso(0),
});

/**
 * The Node's own answer to a routed read, as JSON; none when the page let
 * the request go first, as a reload does with the reads in flight.
 */
export const resultOf = async (route: Route): Promise<Json | undefined> => {
  const response = await route.fetch();
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return;
  }
  const result = fieldOf(fieldOf(body, "payload"), "result");
  return isRecord(result) ? result : {};
};

export const itemsOf = (result: Json): readonly unknown[] => {
  const { items } = result;
  return Array.isArray(items) ? items : [];
};

// A read a fake answers can be in flight when a test ends; this drops the error it throws then.
export const dropRoutesAfterEach = () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
};
