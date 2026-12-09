import type { TreeFragment } from "../../command-tree/index.js";

const terminal = () => import("../index.js");

/** Terminals in a Workspace and their controllers. */
export const TERMINAL_TREE: TreeFragment = {
  groups: [
    ["terminal", "Workspace terminals."],
    ["terminal events", "Terminal events."],
    ["terminal controller", "Terminal control."],
    ["terminal controller request", "Control requests."],
    ["terminal input", "Terminal input."],
  ],
  leaves: [
    [
      "terminal create --workspace <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>] [-- <program> [arguments...]]",
      1,
      "terminal.create",
      "Start a shell or program after '--'.",
      { route: "--workspace", run: [terminal, "runTerminalCreate"] },
    ],
    [
      "terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
      1,
      "terminal.list",
      "List terminals.",
      { route: "--workspace", run: [terminal, "runTerminalList"] },
    ],
    [
      "terminal show <terminal-id>",
      1,
      "terminal.show",
      "Show a terminal.",
      { route: "<terminal-id>", run: [terminal, "runTerminalShow"] },
    ],
    [
      "terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
      1,
      "terminal.read",
      "Read terminal output.",
      { route: "<terminal-id>", run: [terminal, "runTerminalRead"] },
    ],
    [
      "terminal screen <terminal-id>",
      1,
      "terminal.screen",
      "Read terminal screen.",
      { route: "<terminal-id>", run: [terminal, "runTerminalScreen"] },
    ],
    [
      "terminal wait <terminal-id> [--until <exit|pattern|quiet>] [--pattern <text>] [--regex] [--quiet-ms <100..30000>] [--timeout-ms <1..30000>] [--after <chunk-cursor>]",
      1,
      "terminal.wait",
      "Wait for exit, pattern, or quiet.",
      { route: "<terminal-id>", run: [terminal, "runTerminalWait"] },
    ],
    [
      "terminal events list --terminal <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
      1,
      "terminal.events.list",
      "List terminal events.",
      { route: "--terminal", run: [terminal, "runTerminalEventsList"] },
    ],
    [
      "terminal controller request create --terminal <terminal-id> --terminal-generation <1..65535> --lease-ms <1000..30000> [--command-id <id>]",
      1,
      "terminal.controller.request",
      "Request control.",
      { route: "--terminal", run: [terminal, "runControllerRequestCreate"] },
    ],
    [
      "terminal controller request show <controller-request-id> --terminal <terminal-id> --terminal-generation <1..65535>",
      1,
      "terminal.controller.request.show",
      "Show a control request.",
      { route: "--terminal", run: [terminal, "runControllerRequestShow"] },
    ],
    [
      "terminal controller acquire <terminal-id> --request <controller-request-id> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.controller.acquire",
      "Acquire control.",
      { route: "<terminal-id>", run: [terminal, "runControllerAcquire"] },
    ],
    [
      "terminal controller release <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.controller.release",
      "Release control.",
      { route: "<terminal-id>", run: [terminal, "runControllerRelease"] },
    ],
    [
      "terminal input write <terminal-id> (--input-stdin | [--text <text>] [--keys <names>]) --input-id <id> --input-sequence <1..2147483647> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.input.write",
      "Write terminal input.",
      { route: "<terminal-id>", run: [terminal, "runTerminalInputWrite"] },
    ],
    [
      "terminal resize <terminal-id> --columns <2..500> --rows <2..300> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.resize",
      "Resize a terminal.",
      { route: "<terminal-id>", run: [terminal, "runTerminalResize"] },
    ],
    [
      "terminal signal <terminal-id> --signal <hangup|interrupt|terminate> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.signal",
      "Signal a terminal.",
      { route: "<terminal-id>", run: [terminal, "runTerminalSignal"] },
    ],
    [
      "terminal close <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.close",
      "Close a terminal.",
      { route: "<terminal-id>", run: [terminal, "runTerminalClose"] },
    ],
  ],
};
