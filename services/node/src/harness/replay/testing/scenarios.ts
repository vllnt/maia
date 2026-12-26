import { PROMPT_MARKER } from "../../../../scripts/harness-fixture-scan.mjs";
import {
  FAKE_EXECUTOR_HOLD_MARKER,
  FAKE_EXECUTOR_QUESTION_MARKER,
  FAKE_EXECUTOR_TOOL_MARKER,
} from "../../../testing/test-echo/index.js";
import type { ExecutorCapabilities } from "../../registry/index.js";

/** The Session a step runs on when it names none. */
export const FIRST_SESSION = "session_a";

/**
 * One step of a scenario. `wait` ends when the named turn reaches the state:
 * `started` runs, `approval` asks a person, `settled` ends and its stream closes.
 */
export type Step =
  | { readonly do: "answer"; readonly text: string; readonly turn: string }
  | {
      readonly do: "fork";
      readonly session: string;
      readonly text: string;
      readonly turn: string;
    }
  | { readonly do: "interrupt"; readonly turn: string }
  | { readonly do: "restart" }
  | {
      readonly do: "send";
      readonly session?: string;
      readonly text: string;
      readonly turn: string;
    }
  | {
      readonly do: "steer";
      readonly next: string;
      readonly text: string;
      readonly turn: string;
    }
  | {
      readonly do: "wait";
      readonly turn: string;
      readonly until: "approval" | "settled" | "started";
    };

/**
 * `needs` are the capabilities an executor declares to run the scenario. A
 * steer and a fork need none: the registry names the path each takes, or
 * refuses naming the executor and the capability. A native steer joins the
 * running turn, so the turn its `next` names never starts and a wait on that
 * turn waits on the running one.
 */
export type Scenario = {
  readonly name: string;
  readonly needs: readonly (keyof ExecutorCapabilities)[];
  readonly steps: readonly Step[];
};

/** Every scenario prompt starts with the marker, so a recording can redact it whole. */
const prompt = (text: string) => `${PROMPT_MARKER}${text}`;

const hold = prompt(`hold ${FAKE_EXECUTOR_HOLD_MARKER}`);
const first = { turn: "turn_1" } as const;
const second = { turn: "turn_2" } as const;

const sendThenSettle = (turn: string, text: string): readonly Step[] => [
  { do: "send", text, turn },
  { do: "wait", turn, until: "settled" },
];

/** The nine scenarios every executor takes, in the order the matrix lists them. */
export const SCENARIOS: readonly Scenario[] = [
  {
    name: "simple",
    needs: [],
    steps: sendThenSettle("turn_1", prompt("simple")),
  },
  {
    name: "multi-turn",
    needs: [],
    steps: [
      ...sendThenSettle("turn_1", prompt("first")),
      ...sendThenSettle("turn_2", prompt("second")),
    ],
  },
  {
    name: "queued-turn",
    needs: ["queue", "interrupt"],
    steps: [
      { do: "send", text: hold, ...first },
      { do: "wait", until: "started", ...first },
      { do: "send", text: prompt("queued"), ...second },
      { do: "interrupt", ...first },
      { do: "wait", until: "settled", ...first },
      { do: "wait", until: "settled", ...second },
    ],
  },
  {
    name: "interrupt",
    needs: ["interrupt"],
    steps: [
      { do: "send", text: hold, ...first },
      { do: "wait", until: "started", ...first },
      { do: "interrupt", ...first },
      { do: "wait", until: "settled", ...first },
    ],
  },
  {
    name: "steer",
    needs: [],
    steps: [
      { do: "send", text: hold, ...first },
      { do: "wait", until: "started", ...first },
      { do: "steer", next: "turn_2", text: prompt("steer"), ...first },
      { do: "wait", until: "settled", ...first },
      { do: "wait", until: "settled", ...second },
      /* The turn has settled: the Session refuses a steer while idle. */
      { do: "steer", next: "turn_3", text: prompt("late"), ...first },
    ],
  },
  {
    name: "resume",
    needs: ["resume"],
    steps: [
      ...sendThenSettle("turn_1", prompt("before")),
      { do: "restart" },
      ...sendThenSettle("turn_2", prompt("after")),
    ],
  },
  {
    name: "tool-call",
    needs: ["streaming"],
    steps: sendThenSettle(
      "turn_1",
      prompt(`tool ${FAKE_EXECUTOR_TOOL_MARKER}`),
    ),
  },
  {
    name: "approval",
    needs: ["approvals"],
    steps: [
      {
        do: "send",
        text: prompt(`question ${FAKE_EXECUTOR_QUESTION_MARKER}`),
        ...first,
      },
      { do: "wait", until: "approval", ...first },
      { do: "answer", text: prompt("answer"), ...first },
      { do: "wait", until: "settled", ...first },
    ],
  },
  {
    name: "fork",
    needs: [],
    steps: [
      ...sendThenSettle("turn_1", prompt("source")),
      { do: "fork", session: "session_b", text: prompt("fork"), ...second },
      { do: "wait", until: "settled", ...second },
    ],
  },
];
