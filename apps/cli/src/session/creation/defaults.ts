import {
  type LocalNodeCallResult,
  type ProtocolError,
  SESSION_DEFAULT_STALE_ERROR_CODE,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  CliArgumentError,
  type CommandContext,
  type CommandEffect,
  parseOptions,
  requirePositionals,
  writeNodeResult,
} from "../../command-line/index.js";

const SCOPE_OPTIONS: ReadonlySet<string> = new Set([
  "--project",
  "--workspace",
]);

/** The next step for a stale default: name the harness or account this create runs on. */
export const defaultsHint = (error: ProtocolError): string | undefined =>
  error.code === SESSION_DEFAULT_STALE_ERROR_CODE
    ? "Name '--harness' or '--connection' to pick the account."
    : undefined;

/** The one scope the read names; the resolver fills it from the folder when the person names none. */
const scopeOf = (
  projectId: string | undefined,
  workspaceId: string | undefined,
):
  | undefined
  | { readonly projectId: string }
  | { readonly workspaceId: string } => {
  if (projectId !== undefined)
    return workspaceId === undefined ? { projectId } : undefined;
  return workspaceId === undefined ? undefined : { workspaceId };
};

const describeDefaults = ({
  executor,
  projectId,
}: LocalNodeCallResult<"session.defaults.show">): string =>
  executor === undefined
    ? `${projectId}: no last-used harness yet; name one with '--harness' or '--connection'.`
    : [
        `${projectId}: ${executor.kind} on ${executor.connectionId}`,
        ...(executor.model === undefined ? [] : [`model ${executor.model}`]),
        ...(executor.effort === undefined ? [] : [`effort ${executor.effort}`]),
      ].join(", ");

/**
 * `maia session defaults show`: the harness, account, model and effort that
 * `session create --text` takes in this Project when it names none
 * (UXF-8-r1). The Node keeps them from the person's last Session; it writes
 * nothing.
 */
export const runSessionDefaultsShow = (
  tokens: readonly string[],
  context: CommandContext,
): CommandEffect =>
  Effect.gen(function* () {
    const parsed = parseOptions(tokens, SCOPE_OPTIONS);
    requirePositionals(parsed.positionals, 0);
    const { call } = context.dependencies;
    if (call === undefined)
      return yield* new CliArgumentError("Session defaults are unavailable.");
    const target = scopeOf(
      parsed.options.get("--project"),
      parsed.options.get("--workspace"),
    );
    if (target === undefined)
      return yield* new CliArgumentError(
        "Name one Workspace with '--workspace', or a Project with '--project'.",
      );
    const result = yield* call("session.defaults.show", target);
    return writeNodeResult(result, context, {
      refusalHint: defaultsHint,
      toResult: (value) => ({
        command: "session.defaults.show" as const,
        result: value,
      }),
      toText: ({ result: value }) => describeDefaults(value),
    });
  });
