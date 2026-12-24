import type { TreeFragment } from "../../command-tree/row/index.js";

const hold = () => import("../index.js");
const receipt = () => import("../../command-receipt/index.js");
const context = () => import("../../context/index.js");
const port = () => import("../../port-lease/index.js");

/** Emergency holds, receipts, the invocation context and port leases. */
export const SAFETY_TREE: TreeFragment = {
  groups: [
    ["hold", "Emergency holds on exact Projects and accounts."],
    ["receipt", "Outcomes of mutations by command ID."],
    ["context", "The Node or attached Session context."],
    ["port", "Advisory loopback ports."],
    ["port lease", "Port leases for a Session."],
  ],
  leaves: [
    [
      "hold list [--state <active|released>] [--limit <1..100>] [--after <cursor>]",
      1,
      "hold.list",
      "List emergency holds.",
      { run: [hold, "runHoldList"] },
    ],
    [
      "hold place (--input-stdin (--dry-run | --yes) | --confirm-stdin | [--project <project-id>] [--connection <connection-id>] --reason <text> [--stop] [--command-id <id>] (--dry-run | --yes))",
      1,
      ["hold.place.preview", "hold.place.confirm"],
      "Hold a Project or account, with a reason, after a preview.",
      {
        example:
          "maia --json hold place --project project_01 --reason 'Credential leak' --dry-run",
        kind: "two-phase",
        run: [hold, "runHoldPlace"],
      },
    ],
    [
      "hold release (--input-stdin (--dry-run | --yes) | --confirm-stdin)",
      1,
      ["hold.release.preview", "hold.release.confirm"],
      "Release a hold after a preview.",
      { kind: "two-phase", run: [hold, "runHoldRelease"] },
    ],
    [
      "receipt list [--limit <1..32>] [--after <cursor>] [--actor <actor-id>] [--method <method>] [--since <recorded-at>] [--until <recorded-at>]",
      0,
      "receipt.list",
      "List mutation receipts.",
      { run: [receipt, "runReceiptList"] },
    ],
    [
      "receipt show <command-id>",
      0,
      "receipt.get",
      "Show the receipt of one command ID.",
      {
        example: "maia --json receipt show create-1",
        route: "<command-id>",
        run: [receipt, "runReceiptShow"],
      },
    ],
    [
      "context show [--attached]",
      1,
      "context.show",
      "Show the Node's current context, or the attached Session's.",
      { run: [context, "runContextShow"] },
    ],
    [
      "port lease acquire --purpose <label> [--session <session-id>] [--count <1..8>] [--preferred <port>] [--command-id <id>]",
      1,
      "port.lease.acquire",
      "Lease loopback ports for a Session.",
      {
        example:
          "maia --json port lease acquire --purpose dev-server --command-id lease-1",
        run: [port, "runPortLeaseAcquire"],
      },
    ],
    [
      "port lease renew <lease-id> --expected-revision <revision> [--command-id <id>]",
      1,
      "port.lease.renew",
      "Renew a port lease.",
      { run: [port, "runPortLeaseRenew"] },
    ],
    [
      "port lease release <lease-id> [--command-id <id>]",
      1,
      "port.lease.release",
      "Release a port lease.",
      { run: [port, "runPortLeaseRelease"] },
    ],
    [
      "port lease list [--session <session-id>] [--limit <1..100>] [--after <cursor>]",
      1,
      "port.lease.list",
      "List port leases.",
      { run: [port, "runPortLeaseList"] },
    ],
  ],
};
