import { Deferred, Effect, FiberSet, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  describeProcessExit,
  type ManagedOrdinaryProcess,
  type ManagedProcessExit,
  type ManagedProcessInput,
} from "../../runtime/process/resource/contract/index.js";

import type {
  ClaudeProcessBridge,
  ClaudeProcessControl,
} from "./process-bridge.js";
import { sdkNull } from "./sdk-values.js";

/** Manager input writes stay under its per-write pending-input bound. */
const INPUT_CHUNK_BYTES = 16 * 1024;

/** The newest stderr bytes Maia holds in memory for its classifier. */
const STDERR_TAIL_BYTES = 4096;

/** How long a failed start waits for Claude's exit and the rest of its stderr. */
const REPORT_GRACE = "1 second";

/**
 * What Maia saw of a Claude process: how it exited and how much it wrote to
 * stderr. The tail is vendor text that Maia's classifier reads and nothing
 * else: no record, error or log line gets it, because it can echo a key.
 */
export type ClaudeProcessReport = {
  readonly exit?: ManagedProcessExit;
  readonly stderrBytes: number;
  readonly stderrTail: string;
};

/** Reports once the process exited and its stderr closed, or after a short grace. */
export type ClaudeProcessDiagnostics = {
  readonly report: Effect.Effect<ClaudeProcessReport>;
};

type Seen = {
  exit?: ManagedProcessExit;
  stderrBytes: number;
  stderrTail: Uint8Array;
};

type Watch = {
  readonly exited: Deferred.Deferred<true>;
  readonly seen: Seen;
  readonly stderrClosed: Deferred.Deferred<true>;
};

type RunFork = Effect.Success<
  ReturnType<typeof FiberSet.makeRuntime<never, unknown, never>>
>;

const chunksOf = (bytes: Uint8Array): readonly Uint8Array[] =>
  Array.from(
    { length: Math.ceil(bytes.byteLength / INPUT_CHUNK_BYTES) },
    (_, index) =>
      bytes.subarray(
        index * INPUT_CHUNK_BYTES,
        (index + 1) * INPUT_CHUNK_BYTES,
      ),
  );

const reportExit = (bridge: ClaudeProcessBridge, exit: ManagedProcessExit) => {
  if (exit.state === "exited")
    bridge.exited(exit.code, exit.signal as NodeJS.Signals | null);
  else bridge.exited(sdkNull, sdkNull);
};

const keepStderr = (seen: Seen, bytes: Uint8Array) => {
  seen.stderrBytes += bytes.byteLength;
  const joined = new Uint8Array(seen.stderrTail.byteLength + bytes.byteLength);
  joined.set(seen.stderrTail);
  joined.set(bytes, seen.stderrTail.byteLength);
  seen.stderrTail = joined.slice(-STDERR_TAIL_BYTES);
};

/** Node's Writable calls one write at a time, so input chunks stay ordered. */
const controlFor = (input: {
  readonly process_: ManagedOrdinaryProcess;
  readonly runFork: RunFork;
  readonly standardInput: ManagedProcessInput;
}): ClaudeProcessControl => ({
  closeInput: () => input.runFork(Effect.ignore(input.standardInput.close)),
  terminate: () => input.runFork(Effect.ignore(input.process_.terminate)),
  write: (bytes, done) =>
    input.runFork(
      Effect.forEach(
        chunksOf(bytes),
        (chunk) => input.standardInput.write(chunk),
        { discard: true },
      ).pipe(
        Effect.match({
          onFailure: (error) => {
            done(new Error(error.message));
          },
          onSuccess: () => {
            done();
          },
        }),
      ),
    ),
});

const watchStderr = (process_: ManagedOrdinaryProcess, watch: Watch) =>
  Stream.runForEach(process_.standardError, (bytes) =>
    Effect.sync(() => {
      keepStderr(watch.seen, bytes);
    }),
  ).pipe(
    Effect.ignore,
    Effect.ensuring(Deferred.succeed(watch.stderrClosed, true)),
  );

const watchExit = (
  process_: ManagedOrdinaryProcess,
  bridge: ClaudeProcessBridge,
  watch: Watch,
) =>
  process_.exit.pipe(
    Effect.match({
      onFailure: () => {
        bridge.exited(sdkNull, sdkNull);
      },
      onSuccess: (exit) => {
        watch.seen.exit = exit;
        reportExit(bridge, exit);
      },
    }),
    Effect.ensuring(Deferred.succeed(watch.exited, true)),
  );

const forwardOutput = (
  process_: ManagedOrdinaryProcess,
  bridge: ClaudeProcessBridge,
  watch: Watch,
) =>
  Effect.all(
    [
      Effect.forkScoped(
        Stream.runForEach(process_.standardOutput, (bytes) =>
          Effect.sync(() => bridge.stdout.write(bytes)),
        ).pipe(Effect.ignore),
      ),
      Effect.forkScoped(watchStderr(process_, watch)),
      Effect.forkScoped(watchExit(process_, bridge, watch)),
    ],
    { discard: true },
  );

const reportOf = (watch: Watch): Effect.Effect<ClaudeProcessReport> =>
  Effect.all([
    Deferred.await(watch.exited),
    Deferred.await(watch.stderrClosed),
  ]).pipe(
    Effect.timeout(REPORT_GRACE),
    Effect.ignore,
    Effect.andThen(
      Effect.sync(() => ({
        ...(watch.seen.exit === undefined ? {} : { exit: watch.seen.exit }),
        stderrBytes: watch.seen.stderrBytes,
        stderrTail: new TextDecoder().decode(watch.seen.stderrTail),
      })),
    ),
  );

/**
 * Carries the SDK's stdin and the manager's stdout and exit across the
 * bridge, and keeps what a failed start needs to say why.
 */
export const connectClaudeProcess = Effect.fn("ClaudeProcess.connect")(
  function* (
    process_: ManagedOrdinaryProcess,
    bridge: ClaudeProcessBridge,
  ): Effect.fn.Return<ClaudeProcessDiagnostics, NodeRuntimeError, Scope.Scope> {
    const standardInput = process_.standardInput;
    if (standardInput === undefined)
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The Claude process has no standard input.",
        ),
      );
    const runFork = yield* FiberSet.makeRuntime<never, unknown, never>();
    bridge.connect(controlFor({ process_, runFork, standardInput }));
    const watch: Watch = {
      exited: yield* Deferred.make<true>(),
      seen: { stderrBytes: 0, stderrTail: new Uint8Array(0) },
      stderrClosed: yield* Deferred.make<true>(),
    };
    yield* forwardOutput(process_, bridge, watch);
    return { report: reportOf(watch) };
  },
);

/** How much of Claude's stderr the classifier reads, which bounds its work. */
const MAXIMUM_INPUT_CHARACTERS = 4096;

/** Claude Code refused to start because its Bash sandbox cannot run here. */
const SANDBOX_UNAVAILABLE =
  /sandbox required but unavailable|sandbox is enabled but dependencies are missing/iu;

/** The sandbox tools Claude Code names when it lacks them, in Maia's words. */
const SANDBOX_TOOLS = [
  {
    marker: /bubblewrap \(bwrap\) not installed|\bbwrap not installed/iu,
    name: "bubblewrap (bwrap)",
    package: "bubblewrap",
  },
  { marker: /\bsocat not installed/iu, name: "socat", package: "socat" },
] as const;

type SandboxTool = (typeof SANDBOX_TOOLS)[number];

type StartCause =
  | { readonly kind: "sandbox_unavailable"; readonly missing: SandboxTool[] }
  | { readonly kind: "silent" }
  | { readonly kind: "unrecognised" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A cause class read from vendor text that Maia never repeats. */
const startCause = (report: ClaudeProcessReport): StartCause => {
  if (report.stderrBytes === 0) return { kind: "silent" };
  const text = report.stderrTail.slice(-MAXIMUM_INPUT_CHARACTERS);
  if (!SANDBOX_UNAVAILABLE.test(text)) return { kind: "unrecognised" };
  return {
    kind: "sandbox_unavailable",
    missing: SANDBOX_TOOLS.filter((tool) => tool.marker.test(text)),
  };
};

/**
 * The Agent SDK tags its errors with a fixed class (`process_exited_nonzero`,
 * `initialize_timeout`, ...); a value outside that shape reads as none.
 */
const sdkErrorClass = (error: unknown): string | undefined =>
  isObject(error) &&
  typeof error.errorClass === "string" &&
  /^[a-z_]{1,40}$/u.test(error.errorClass)
    ? error.errorClass
    : undefined;

const listed = (names: readonly string[]): string =>
  names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

const sandboxSentence = (missing: readonly SandboxTool[]): string => {
  if (missing.length === 0)
    return "its Bash sandbox cannot start on this host. Run 'maia doctor'.";
  const packages = missing.map((tool) => tool.package).join(" ");
  const one = missing.length === 1;
  return `its Bash sandbox cannot start on this host because ${listed(missing.map((tool) => tool.name))} ${one ? "is" : "are"} not installed. Install ${one ? "it" : "them"}, for example with 'apt install ${packages}'.`;
};

const START_FAILED = "Claude Code did not finish its initialization";

const startHead = (error: unknown, report: ClaudeProcessReport): string => {
  const sdkClass = sdkErrorClass(error);
  const facts = [
    report.exit === undefined ? undefined : describeProcessExit(report.exit),
    sdkClass === undefined ? undefined : `Agent SDK ${sdkClass}`,
  ].filter((fact) => fact !== undefined);
  return facts.length === 0
    ? START_FAILED
    : `${START_FAILED} (${facts.join("; ")})`;
};

/**
 * The failure for a Claude Code that did not initialize, in Maia's words:
 * how the process ended, the Agent SDK's error class and a cause class read
 * from its stderr. It never repeats Claude's text, which can echo a key.
 */
export const claudeInitializationError = (
  error: unknown,
  report: ClaudeProcessReport,
): NodeRuntimeError => {
  const head = startHead(error, report);
  const cause = startCause(report);
  switch (cause.kind) {
    case "sandbox_unavailable":
      return makeNodeRuntimeError(
        "configuration_invalid",
        `${head}: ${sandboxSentence(cause.missing)}`,
      );
    case "silent":
      return makeNodeRuntimeError(
        "transport_failed",
        `${head}. It wrote no error output; run 'maia doctor'.`,
      );
    case "unrecognised":
      return makeNodeRuntimeError(
        "transport_failed",
        `${head}. Maia keeps no copy of its ${String(report.stderrBytes)} bytes of error output; run 'maia doctor'.`,
      );
  }
};

/**
 * Fails with {@link claudeInitializationError}. The Node log gets the cause
 * class, the exit, the SDK's class and the stderr size, never its text.
 */
export const failClaudeInitialization = (
  error: unknown,
  report: ClaudeProcessReport,
): Effect.Effect<never, NodeRuntimeError> => {
  const cause = startCause(report);
  const missing =
    cause.kind === "sandbox_unavailable"
      ? cause.missing.map((tool) => tool.package)
      : [];
  return Effect.logWarning(
    "maia.node.claude_initialization_failed",
    new Map<string, unknown>([
      ["cause", cause.kind],
      [
        "exit",
        report.exit === undefined
          ? "running"
          : describeProcessExit(report.exit),
      ],
      ["missing", missing],
      ["sdkErrorClass", sdkErrorClass(error) ?? "none"],
      ["stderrBytes", report.stderrBytes],
    ]),
  ).pipe(Effect.andThen(Effect.fail(claudeInitializationError(error, report))));
};
