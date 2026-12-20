import { Effect, type Layer } from "effect";

import {
  type NodeRuntimeError,
  toProtocolError,
} from "../../runtime/errors/index.js";
import {
  isRefusal,
  type ServiceError,
  type ServiceHost,
} from "../../service/index.js";

import { parseServiceCommandLine } from "./parse.js";
import {
  currentHost,
  type NodeServiceResult,
  runServiceCommand,
  type ServiceServices,
  serviceServicesLayer,
} from "./run.js";
import { formatService } from "./text.js";

const EXIT_SOFTWARE = 70;
const EXIT_UNAVAILABLE = 69;
const EXIT_USAGE = 64;

type Io = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

type Output = { readonly io: Io; readonly json: boolean };

const reportError = (
  error: {
    readonly code: string;
    readonly message: string;
    readonly reason?: string;
  },
  exitCode: number,
  output: Output,
): number => {
  output.io.stderr(
    output.json
      ? `${JSON.stringify({ error: { ...error, retryable: false }, ok: false })}\n`
      : `maia-node: ${error.message}\nRun 'maia-node --help' for usage.\n`,
  );
  return exitCode;
};

const reportSuccess = (result: NodeServiceResult, output: Output): number => {
  output.io.stdout(
    output.json
      ? `${JSON.stringify({ ok: true, result })}\n`
      : formatService(result),
  );
  return 0;
};

/** A refusal exits 69 and names its reason; a failed step exits 70. */
const reportFailure = (
  error: NodeRuntimeError | ServiceError,
  output: Output,
): number => {
  if (error._tag !== "ServiceError") {
    return reportError(toProtocolError(error), EXIT_SOFTWARE, output);
  }
  const { message, reason } = error;
  const refused = isRefusal(error);
  return reportError(
    { code: refused ? "service_refused" : "service_failed", message, reason },
    refused ? EXIT_UNAVAILABLE : EXIT_SOFTWARE,
    output,
  );
};

type ServiceCommandLineOptions = {
  /** The Maia home; `MAIA_HOME`, else `~/.maia`. */
  readonly home?: string;
  /** The machine to work on; this one when absent. */
  readonly host?: ServiceHost;
  readonly io: Io;
  readonly services?: Layer.Layer<ServiceServices>;
  /** This `maia-node`'s version, which `service start` reports. */
  readonly version: string;
};

/**
 * Runs `maia-node service ...` and returns its exit code: 0, 64 for a usage
 * error, 69 for a refusal (its `reason` names it) and 70 for a failed step.
 */
export const runServiceCommandLine = (
  arguments_: readonly string[],
  {
    home,
    host,
    io,
    services = serviceServicesLayer,
    version,
  }: ServiceCommandLineOptions,
): Effect.Effect<number> => {
  const parsed = parseServiceCommandLine(arguments_);
  const output = { io, json: arguments_.includes("--json") };
  if (typeof parsed === "string") {
    const error = { code: "invalid_argument", message: parsed };
    return Effect.sync(() => reportError(error, EXIT_USAGE, output));
  }
  return (host === undefined ? currentHost(home) : Effect.succeed(host)).pipe(
    Effect.flatMap((machine) => runServiceCommand(parsed, machine, version)),
    Effect.provide(services),
    Effect.map((result) => reportSuccess(result, output)),
    Effect.catch((error) => Effect.sync(() => reportFailure(error, output))),
  );
};
