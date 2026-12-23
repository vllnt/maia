import { type Sent, succeeded } from "../../../testing/fake-page";

/** A field of an object the page sent, or nothing. */
export const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** The operation and parameters of one request the page sent (its envelope's payload). */
export const requestOf = (sent: Sent) => {
  const payload = fieldOf(JSON.parse(sent.body), "payload");
  return {
    method: String(fieldOf(payload, "method")),
    parameters: fieldOf(payload, "parameters"),
  };
};

/** One page of a list of `count` records after the request's cursor, with the next cursor while more remain. */
export const pageOf = (
  sent: Sent,
  list: {
    readonly count: number;
    readonly make: (index: number) => object;
    readonly method: string;
  },
) => {
  const cursor = fieldOf(requestOf(sent).parameters, "afterCursor");
  const from =
    typeof cursor === "string" ? Number(cursor.replace("cursor_", "")) : 0;
  const to = Math.min(from + 100, list.count);
  return succeeded(sent, {
    items: Array.from({ length: to - from }, (_, index) =>
      list.make(from + index),
    ),
    method: list.method,
    ...(to < list.count ? { nextCursor: `cursor_${String(to)}` } : {}),
  });
};

/** A record id as the Node writes it: 32 hex digits. */
export const hex = (index: number) => index.toString(16).padStart(32, "0");
