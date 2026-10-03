import type { GroupRow, LeafRow } from "./row.js";

/** The terminal fragment of the command tree: group summaries and leaves. */

export const TERMINAL_GROUPS: readonly GroupRow[] = [
  ["terminal", "Terminals in a Workspace."],
  ["terminal controller", "Control of a terminal."],
  ["terminal input", "Terminal input."],
];

export const TERMINAL_LEAVES: readonly LeafRow[] = [
  [
    "terminal create <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>]",
    1,
    "terminal.create",
    "Create a terminal in a Workspace.",
  ],
  [
    "terminal controller request <terminal-id> --terminal-generation <1..65535> --lease-ms <1000..30000> [--command-id <id>]",
    1,
    "terminal.controller.request",
    "Request control of a terminal.",
  ],
  [
    "terminal controller request show <terminal-id> <controller-request-id> --terminal-generation <1..65535>",
    1,
    "terminal.controller.request.show",
    "Show a terminal control request.",
  ],
  [
    "terminal controller acquire <terminal-id> <controller-request-id> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.controller.acquire",
    "Acquire control of a terminal.",
  ],
  [
    "terminal controller release <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.controller.release",
    "Release control of a terminal.",
  ],
  [
    "terminal events <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
    1,
    "terminal.events.list",
    "List a terminal's events.",
  ],
  [
    "terminal input write <terminal-id> --input-stdin --input-id <id> --input-sequence <1..2147483647> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.input.write",
    "Write input to a terminal you control.",
  ],
  [
    "terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
    1,
    "terminal.list",
    "List a Workspace's terminals.",
  ],
  [
    "terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
    1,
    "terminal.read",
    "Read a terminal's output.",
  ],
  [
    "terminal resize <terminal-id> --columns <2..500> --rows <2..300> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.session.resize",
    "Resize a terminal you control.",
  ],
  ["terminal show <terminal-id>", 1, "terminal.show", "Show one terminal."],
  [
    "terminal signal <terminal-id> --signal <hangup|interrupt|terminate> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.session.signal",
    "Signal a terminal you control.",
  ],
  [
    "terminal close <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
    1,
    "terminal.session.close",
    "Close a terminal you control.",
  ],
];
