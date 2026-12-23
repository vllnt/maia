import {
  available,
  type Candidate,
  directoryOf,
  namesFor,
  type PinnedExecutor,
  unavailable,
} from "./candidates.js";
import { COMMANDS, type ExecutorFacts } from "./facts.js";
import { failureText } from "./failures.js";

export type Runtime = { readonly bin: string; readonly sha256: string };

/** The probe's facts, the runtime and the planned PATH order a pin reads. */
export type PinContext = {
  readonly facts: ExecutorFacts;
  readonly order: readonly string[];
  readonly runtime: Runtime;
};

const firstWith = (context: PinContext, name: string): string | undefined =>
  context.order.find((directory) =>
    directory === context.runtime.bin
      ? name === "node"
      : namesFor(context.facts, directory).includes(name),
  );

const nodeInterpreter = (
  context: PinContext,
): PinnedExecutor["interpreter"] | string => {
  const { facts, runtime } = context;
  const directory = firstWith(context, "node");
  if (directory === runtime.bin)
    return { path: `${runtime.bin}/node`, sha256: runtime.sha256 };
  const owner = Object.values(facts.executables).find(
    (executable) =>
      executable.binary?.ok === true &&
      directoryOf(executable.binary.path) === directory,
  );
  const node = owner?.node;
  if (node?.ok === true) return { path: node.path, sha256: node.sha256 };
  return node?.ok === false
    ? `its node interpreter is unsafe: ${failureText(node.cause)}`
    : "Maia found no node interpreter to pin for it";
};

const interpreterFor = (
  candidate: Candidate,
  context: PinContext,
): PinnedExecutor["interpreter"] | string | undefined => {
  const binary = available(candidate);
  if (binary === undefined) return undefined;
  if (binary.shebang.kind === "env" && binary.shebang.name === "node")
    return nodeInterpreter(context);
  if (binary.shebang.kind !== "absolute") return undefined;
  const interpreter = candidate.facts.interpreter;
  if (interpreter?.ok === true)
    return { path: interpreter.path, sha256: interpreter.sha256 };
  return `its interpreter ${binary.shebang.path} is unsafe: ${interpreter?.ok === false ? failureText(interpreter.cause) : "not checked"}`;
};

type Pinning = (candidate: Candidate, context: PinContext) => PinnedExecutor;

export const pin: Pinning = (candidate, context) => {
  const binary = candidate.facts.binary;
  if (!binary?.ok)
    return unavailable(
      candidate,
      failureText(binary?.cause ?? { id: "notProbed" }),
      binary?.path,
    );
  const first = firstWith(context, candidate.command);
  if (first !== directoryOf(binary.path))
    return unavailable(
      candidate,
      first === undefined
        ? `the Node looks it up as ${candidate.command}, and this file has another name`
        : `${first}/${candidate.command} shadows it on the unit's PATH`,
      binary.path,
    );
  const interpreter = interpreterFor(candidate, context);
  if (typeof interpreter === "string")
    return unavailable(candidate, interpreter, binary.path);
  return {
    executor: candidate.executor,
    path: binary.path,
    realPath: binary.real,
    sha256: binary.sha256,
    source: candidate.facts.source,
    state: "available",
    ...(interpreter === undefined ? {} : { interpreter }),
  };
};

export const candidatesOf = (facts: ExecutorFacts): readonly Candidate[] =>
  COMMANDS.map(([executor, command]) => ({
    command,
    executor,
    facts: facts.executables[command],
  }));
