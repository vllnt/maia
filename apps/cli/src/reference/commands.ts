import type { LocalNodeCallParameters, LocalNodeCallResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  cell,
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  LOCAL_NODE,
  parseOptions,
  writeNodeResult,
} from "../command-line/index.js";

import { workingFolder } from "./resolve.js";

type Parameters = LocalNodeCallParameters<"reference.resolve">;
type Kind = Parameters["kind"];

const KINDS: ReadonlySet<string> = new Set<Kind>([
  "connection",
  "container",
  "project",
  "session",
  "workspace",
]);

const isKind = (value: string | undefined): value is Kind =>
  KINDS.has(value ?? "");

/** A reference, or without one the folder's default for the local Node. */
const readParameters = (
  tokens: readonly string[],
  context: CommandContext,
): Parameters => {
  const parsed = parseOptions(tokens, new Set(["--project"]));
  const [kind, reference, ...extra] = parsed.positionals;
  if (!isKind(kind) || extra.length > 0)
    throw new CliArgumentError(
      "Name one kind (connection, container, project, session or workspace) and at most one reference.",
    );
  const projectId = parsed.options.get("--project");
  const path =
    context.node === undefined || context.node === LOCAL_NODE
      ? workingFolder(context.io.cwd)
      : undefined;
  if (reference === undefined)
    return { kind, ...(path === undefined ? {} : { path }) };
  return { kind, reference, ...(projectId === undefined ? {} : { projectId }) };
};

const line = (id: string, label: string | undefined): string =>
  `${id}${label === undefined ? "" : `\t${cell(label)}`}\n`;

const formatResolution = (
  value: LocalNodeCallResult<"reference.resolve">,
): string =>
  value.outcome === "resolved"
    ? line(value.id, value.label)
    : value.candidates
        .map((candidate) => line(candidate.id, candidate.label))
        .join("");

/**
 * `maia reference resolve <kind> [<reference>] [--project <project-id>]`:
 * the exact ID of what a person called something, or without a reference
 * the current folder's Project or Workspace.
 */
export const runReferenceResolve = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect => {
  const parameters = readParameters(tokens, context);
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.die(new Error("Missing the typed Node call."));
  return Effect.map(call("reference.resolve", parameters), (result) =>
    writeNodeResult(result, context, {
      toResult: (value) => ({ command: "reference.resolve", result: value }),
      toText: ({ result: value }) => formatResolution(value),
    }),
  );
};
