import type { GroupRow, LeafRow } from "./row.js";

/** The safety fragment of the command tree: group summaries and leaves. */

export const SAFETY_GROUPS: readonly GroupRow[] = [
  ["hold", "Emergency holds on exact Projects and accounts."],
  ["receipt", "Outcomes of mutations by command ID."],
  ["context", "The Node or attached Session context."],
  ["port", "Advisory loopback port leases."],
];

export const SAFETY_LEAVES: readonly LeafRow[] = [
  [
    "context show [--attached]",
    1,
    "context.show",
    "Show the Node's current context, or the attached Session's.",
  ],
  [
    "receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]",
    0,
    "receipt.list",
    "List mutation receipts.",
  ],
  [
    "receipt show <command-id>",
    0,
    "receipt.get",
    "Show the receipt of one command ID.",
    { example: "maia --json receipt show create-1" },
  ],
  [
    "port lease --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>] [--command-id <id>]",
    1,
    "port.lease.acquire",
    "Lease loopback ports for a Session.",
    {
      example:
        "maia --json port lease --purpose dev-server --command-id lease-1",
    },
  ],
  [
    "port renew <lease-id> --expected-revision <revision> [--command-id <id>]",
    1,
    "port.lease.renew",
    "Renew a port lease.",
  ],
  [
    "port release <lease-id> [--command-id <id>]",
    1,
    "port.lease.release",
    "Release a port lease.",
  ],
  [
    "port list [--session <session-id>] [--limit <1..100>] [--after <cursor>]",
    1,
    "port.lease.list",
    "List port leases.",
  ],
  [
    "hold list [--state <active|released>] [--limit <1..100>] [--after <cursor>]",
    1,
    "hold.list",
    "List emergency holds.",
  ],
  [
    "hold place-preview --input-stdin",
    1,
    "hold.place.preview",
    "Preview an emergency hold.",
  ],
  [
    "hold place-confirm --input-stdin",
    1,
    "hold.place.confirm",
    "Confirm a previewed emergency hold.",
  ],
  [
    "hold release-preview --input-stdin",
    1,
    "hold.release.preview",
    "Preview releasing a hold.",
  ],
  [
    "hold release-confirm --input-stdin",
    1,
    "hold.release.confirm",
    "Confirm a previewed hold release.",
  ],
];
