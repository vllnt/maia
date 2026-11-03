const events = () => import("../index.js");

/** The Node's public events, read by cursor. */
export const EVENTS_TREE = {
  groups: [["events", "The Node's public events, read by cursor."]],
  leaves: [
    [
      "events read [--kind <kind>]... [--since <cursor>] [--subject <type>:<id>] [--limit <1..100>]",
      1,
      "events.read",
      "Read one page of public events after a cursor.",
      {
        example: "maia --json events read --since <cursor> --limit 50",
        run: [events, "runEventsRead"],
      },
    ],
  ],
} as const;
