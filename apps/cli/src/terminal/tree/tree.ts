import type { TreeFragment } from "../../command-tree/row/index.js";

const t = () => import("../index.js");

/** Terminals in a Workspace and their controllers. */
export const TERMINAL_TREE: TreeFragment = {
  groups: [
    ["terminal", "Terminals."],
    ["terminal events", "Events."],
    ["terminal controller", "Control."],
    ["terminal controller request", "Requests."],
    ["terminal input", "Input."],
  ],
  leaves: [
    [
      "terminal create --workspace <workspace-id> [--interactive --columns <2..500> --rows <2..300>] [--command-id <id>] [-- <program> [arguments...]]",
      1,
      "terminal.create",
      "Start terminal.",
      { route: "--workspace", run: [t, "runTerminalCreate"] },
    ],
    [
      "terminal list --workspace <workspace-id> [--limit <1..100>] [--after <cursor>]",
      1,
      "terminal.list",
      "List.",
      { route: "--workspace", run: [t, "runTerminalList"] },
    ],
    [
      "terminal show <terminal-id>",
      1,
      "terminal.show",
      "Show.",
      { route: "<terminal-id>", run: [t, "runTerminalShow"] },
    ],
    [
      "terminal read <terminal-id> [--limit <1..8>] [--after <chunk-cursor>]",
      1,
      "terminal.read",
      "Read output.",
      { route: "<terminal-id>", run: [t, "runTerminalRead"] },
    ],
    [
      "terminal screen <terminal-id>",
      1,
      "terminal.screen",
      "Read screen.",
      { route: "<terminal-id>", run: [t, "runTerminalScreen"] },
    ],
    [
      "terminal wait <terminal-id> [--until <exit|pattern|quiet>] [--pattern <text>] [--regex] [--quiet-ms <100..30000>] [--timeout-ms <1..30000>] [--after <chunk-cursor>]",
      1,
      "terminal.wait",
      "Wait.",
      { route: "<terminal-id>", run: [t, "runTerminalWait"] },
    ],
    [
      "terminal shell-integration <bash|zsh|fish>",
      1,
      "",
      "Shell hooks.",
      { json: false, kind: "local", run: [t, "runTerminalShellIntegration"] },
    ],
    [
      "terminal events list --terminal <terminal-id> [--limit <1..32>] [--after <terminal-cursor>]",
      1,
      "terminal.events.list",
      "List.",
      { route: "--terminal", run: [t, "runTerminalEventsList"] },
    ],
    [
      "terminal controller request create --terminal <terminal-id> --terminal-generation <1..65535> --lease-ms <1000..30000> [--command-id <id>]",
      1,
      "terminal.controller.request",
      "Create.",
      { route: "--terminal", run: [t, "runControllerRequestCreate"] },
    ],
    [
      "terminal controller request show <controller-request-id> --terminal <terminal-id> --terminal-generation <1..65535>",
      1,
      "terminal.controller.request.show",
      "Show.",
      { route: "--terminal", run: [t, "runControllerRequestShow"] },
    ],
    [
      "terminal controller acquire <terminal-id> --request <controller-request-id> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.controller.acquire",
      "Acquire.",
      { route: "<terminal-id>", run: [t, "runControllerAcquire"] },
    ],
    [
      "terminal controller release <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.controller.release",
      "Release.",
      { route: "<terminal-id>", run: [t, "runControllerRelease"] },
    ],
    [
      "terminal input write <terminal-id> (--input-stdin | [--text <text>] [--keys <names>]) --input-id <id> --input-sequence <1..2147483647> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.input.write",
      "Write.",
      { route: "<terminal-id>", run: [t, "runTerminalInputWrite"] },
    ],
    [
      "terminal resize <terminal-id> --columns <2..500> --rows <2..300> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.resize",
      "Resize.",
      { route: "<terminal-id>", run: [t, "runTerminalResize"] },
    ],
    [
      "terminal signal <terminal-id> --signal <hangup|interrupt|terminate> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.signal",
      "Signal.",
      { route: "<terminal-id>", run: [t, "runTerminalSignal"] },
    ],
    [
      "terminal close <terminal-id> --controller-id <id> --controller-epoch <epoch> --controller-revision <revision> --controller-expires-at <timestamp> --terminal-generation <1..65535> --expected-revision <revision> [--command-id <id>]",
      1,
      "terminal.session.close",
      "Close.",
      { route: "<terminal-id>", run: [t, "runTerminalClose"] },
    ],
  ],
};
