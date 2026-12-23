/**
 * TEST INFRASTRUCTURE. The list reads straight through the SDK, as every
 * client sends them (latency and bytes per call, no browser), and through
 * the built CLI (wall time with process start, bytes and lines printed). A
 * failed read stays in the evidence with its error: on 4 Dec a 3,000-item
 * chat's history read failed, and a benchmark that stopped there would hide
 * it.
 */
import { performance } from "node:perf_hooks";

import { inOrder } from "../seed/seed-steps.ts";
import { runCli } from "../stack/node.ts";

import { median, quantile } from "./measure.ts";
import type { BenchStack } from "./scenarios.ts";
import { BENCH, type BenchSeeded } from "./seed.ts";

/** Direct reads per operation after one warm-up. */
const READS = 10;

/** CLI runs per command. */
const CLI_RUNS = 3;

const sent = { count: 0 };

/** Request options with a message id no other request of the run takes. */
const request = (name: string) => {
  sent.count += 1;
  return { messageId: `request_web_bench_${name}_${String(sent.count)}` };
};

type Client = BenchStack["node"]["client"];

/** One read straight through the SDK. */
type Read = {
  readonly name: string;
  readonly read: (client: Client, seeded: BenchSeeded) => Promise<unknown>;
};

const history = (offset: number): Read => ({
  name: `session.history.read chat offset=${String(offset)} limit=50`,
  read: async (client, { chat }) =>
    client.readSessionHistory(
      {
        limit: 50,
        offset,
        target: { kind: "session", sessionId: chat },
      },
      request("history"),
    ),
});

/** The first page of each list as the clients ask for it today, and the chat's oldest and newest pages. */
const READS_OF: readonly Read[] = [
  {
    name: "project.list limit=100",
    read: async (client) => client.listProjects({ limit: 100 }, request("p")),
  },
  {
    name: "container.index.list limit=500",
    read: async (client) =>
      client.listContainerIndex({ limit: 500 }, request("index")),
  },
  {
    name: "session.list project limit=100",
    read: async (client, { first }) =>
      client.listSessions({ limit: 100, projectId: first }, request("s")),
  },
  {
    name: "inbox.list limit=50",
    read: async (client) => client.listInbox({ limit: 50 }, request("inbox")),
  },
  history(0),
  history(BENCH.chatItems - 50),
];

const errorOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** One timed call: its time and the bytes of its JSON answer. */
const timedCall = async (call: () => Promise<unknown>) => {
  const started = performance.now();
  const result = await call();
  return {
    bytes: Buffer.byteLength(JSON.stringify(result)),
    ms: performance.now() - started,
  };
};

const timedRead = async (stack: BenchStack, { name, read }: Read) => {
  const call = async () => read(stack.node.client, stack.seeded);
  try {
    await call();
    const runs = await inOrder(Array.from({ length: READS }), async () =>
      timedCall(call),
    );
    const times = runs.map(({ ms }) => ms);
    return {
      bytes: runs[0]?.bytes ?? 0,
      name,
      p50Ms: median(times),
      p95Ms: quantile(times, 0.95),
    };
  } catch (error: unknown) {
    return { error: errorOf(error), name };
  }
};

/** Every list read, one after the other. */
export const nodeReads = async (stack: BenchStack) =>
  inOrder(READS_OF, async (read) => timedRead(stack, read));

/** The CLI commands that read the same lists. */
const cliCommands = ({ chat, first }: BenchSeeded) => [
  ["project", "list"],
  ["session", "list", "--project", first],
  ["inbox", "list"],
  ["session", "history", "read", chat],
];

const timedCli = async (stack: BenchStack, command: readonly string[]) => {
  try {
    const runs = await inOrder(Array.from({ length: CLI_RUNS }), async () => {
      const started = performance.now();
      const { code, stdout } = await runCli(stack.node, command);
      if (code !== 0)
        throw new Error(
          `exit ${String(code)}: ${stdout.trim().split("\n").at(-1) ?? ""}`,
        );
      return {
        bytes: Buffer.byteLength(stdout),
        lines: stdout.split("\n").filter((line) => line.trim() !== "").length,
        ms: performance.now() - started,
      };
    });
    return {
      bytes: runs[0]?.bytes ?? 0,
      command: command.join(" "),
      lines: runs[0]?.lines ?? 0,
      p50Ms: median(runs.map(({ ms }) => ms)),
    };
  } catch (error: unknown) {
    return { command: command.join(" "), error: errorOf(error) };
  }
};

/** Every CLI command, plain then `--json`, one after the other. */
export const cliRuns = async (stack: BenchStack) =>
  inOrder(
    cliCommands(stack.seeded).flatMap((command) => [
      command,
      ["--json", ...command],
    ]),
    async (command) => timedCli(stack, command),
  );
