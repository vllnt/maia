import type {
  LocalNodeCallParameters,
  LocalNodeCallResult,
  ProtocolError,
} from "@maiaos/sdk";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import {
  CliArgumentError,
  type CliResolution,
  type CliServices,
  type CommandContext,
  parseOptions,
  reportError,
} from "../command-line/index.js";
import { parseUsage, type TreeArgument } from "../command-tree/index.js";
import type { CliNodeCall } from "../local-node/index.js";

type ResolveParameters = LocalNodeCallParameters<"reference.resolve">;
type ResolveResult = LocalNodeCallResult<"reference.resolve">;
type Resolved = Extract<ResolveResult, { readonly outcome: "resolved" }>;
type Ambiguous = Extract<ResolveResult, { readonly outcome: "ambiguous" }>;
type Kind = ResolveParameters["kind"];

export type ResolvedArguments =
  | { readonly exitCode: number; readonly ok: false }
  | {
      readonly ok: true;
      readonly resolutions: readonly CliResolution[];
      readonly tokens: readonly string[];
    };

/** The Node refused a resolution; the CLI already reported its error. */
class ReferenceRefused extends Data.TaggedError("ReferenceRefused")<{
  readonly error: ProtocolError;
}> {}

const NOUNS: Readonly<Record<Kind, string>> = {
  connection: "Connection",
  container: "Container",
  project: "Project",
  session: "Session",
  workspace: "Workspace",
};
const PLACEHOLDER = /^<(?:[a-z]+-)*?([a-z]+)(?:-id)?>$/u;

const isKind = (value: string): value is Kind => Object.hasOwn(NOUNS, value);

/** `<session-id>`, `<recipient-session-id>` and `<connection>` name a resource of that kind. */
const kindOf = (placeholder: string | undefined): Kind | undefined => {
  const word = PLACEHOLDER.exec(placeholder ?? "")?.[1] ?? "";
  return isKind(word) ? word : undefined;
};

/**
 * A value tagged with its kind is an ID the Node checks itself, except a
 * tagged prefix (4 to 31 hexadecimal digits): a full ID needs no
 * resolution and works under a Session credential.
 */
const isExactId = (kind: Kind, value: string): boolean =>
  value.startsWith(`${kind}_`) &&
  !/^[0-9a-f]{4,31}$/u.test(value.slice(kind.length + 1));

type Target = {
  readonly argument: string;
  readonly index: number;
  readonly kind: Kind;
};

type Walk = {
  readonly given: ReadonlySet<string>;
  readonly pending?: string;
  readonly position: number;
  readonly targets: readonly Target[];
};

type Grammar = {
  readonly options: ReadonlyMap<string, Kind | undefined>;
  readonly positionals: readonly TreeArgument[];
};

/** A value option's value: a target when it names a resource kind. */
const stepValue = (
  grammar: Grammar,
  { pending = "", ...walk }: Walk,
  index: number,
): Walk => {
  const kind = grammar.options.get(pending);
  return kind === undefined
    ? walk
    : {
        ...walk,
        targets: [...walk.targets, { argument: pending, index, kind }],
      };
};

/** A positional: a target when its usage slot names a resource kind. */
const stepPositional = (grammar: Grammar, walk: Walk, index: number): Walk => {
  const { positionals } = grammar;
  const slot = positionals[Math.min(walk.position, positionals.length - 1)];
  const kind = kindOf(slot?.name);
  return {
    ...walk,
    position: walk.position + 1,
    targets:
      slot === undefined || kind === undefined
        ? walk.targets
        : [...walk.targets, { argument: slot.name, index, kind }],
  };
};

const step = (
  grammar: Grammar,
  walk: Walk,
  [token, index]: readonly [string, number],
): Walk => {
  if (walk.pending !== undefined) return stepValue(grammar, walk, index);
  if (!token.startsWith("--")) return stepPositional(grammar, walk, index);
  const given = new Set([...walk.given, token.split("=")[0] ?? token]);
  return grammar.options.has(token)
    ? { ...walk, given, pending: token }
    : { ...walk, given };
};

const grammarOf = (arguments_: readonly TreeArgument[]): Grammar => ({
  options: new Map(
    arguments_.flatMap((argument) =>
      argument.name.startsWith("--") && argument.value !== undefined
        ? [[argument.name, kindOf(argument.value)] as const]
        : [],
    ),
  ),
  positionals: arguments_.filter((argument) => argument.name.startsWith("<")),
});

/**
 * Where each reference sits among the tokens, and the options present. An
 * unknown, repeated or valueless option is a usage error before any request.
 */
const locateTargets = (
  arguments_: readonly TreeArgument[],
  tokens: readonly string[],
): Walk => {
  const grammar = grammarOf(arguments_);
  const end = tokens.indexOf("--");
  const head = tokens.slice(0, end === -1 ? tokens.length : end);
  parseOptions(
    head,
    new Set(grammar.options.keys()),
    new Set(
      arguments_.flatMap((argument) =>
        argument.name.startsWith("--") && argument.value === undefined
          ? [argument.name]
          : [],
      ),
    ),
  );
  return head
    .map((token, index) => [token, index] as const)
    .reduce<Walk>((walk, entry) => step(grammar, walk, entry), {
      given: new Set(),
      position: 0,
      targets: [],
    });
};

/** A required scope option missing from the command, alone or as one of a group. */
const missingScope = (
  arguments_: readonly TreeArgument[],
  given: ReadonlySet<string>,
): readonly TreeArgument[] | undefined => {
  const scope = arguments_.find(
    (argument) =>
      argument.required === true &&
      (argument.name === "--workspace" || argument.name === "--project"),
  );
  if (scope === undefined) return undefined;
  const group =
    scope.oneOf === undefined
      ? [scope]
      : arguments_.filter((argument) => argument.oneOf === scope.oneOf);
  return group.some((argument) => given.has(argument.name)) ? undefined : group;
};

const ambiguous = (
  argument: string,
  reference: string | undefined,
  result: Ambiguous,
): CliArgumentError =>
  new CliArgumentError(
    `${reference === undefined ? `The default ${argument}` : `'${reference}'`} matches ${String(result.candidates.length)} ${NOUNS[result.kind]}s: ${result.candidates
      .map((candidate) =>
        candidate.label === undefined
          ? candidate.id
          : `${candidate.id} (${candidate.label})`,
      )
      .join(", ")}. Pass ${argument} with a full ID.`,
  );

/** One Node read. */
const ask = (
  call: CliNodeCall,
  parameters: ResolveParameters,
): Effect.Effect<ResolveResult, ReferenceRefused, CliServices> =>
  Effect.flatMap(call("reference.resolve", parameters), (result) =>
    result.ok
      ? Effect.succeed(result.value)
      : Effect.fail(new ReferenceRefused({ error: result.error })),
  );

const resolution = (
  argument: string,
  result: Resolved,
  reference?: string,
): CliResolution => ({
  argument,
  id: result.id,
  kind: result.kind,
  ...(result.label === undefined ? {} : { label: result.label }),
  match: result.match,
  ...(reference === undefined ? {} : { reference }),
});

type Resolving = {
  readonly resolutions: readonly CliResolution[];
  readonly tokens: readonly string[];
};

/** The Project a Session or Workspace reference resolves inside, when the command names one. */
const scopeOf = (
  state: Resolving,
  target: Target,
): Pick<ResolveParameters, "projectId"> => {
  const projectId = state.resolutions.find(
    (item) => item.argument === "--project",
  )?.id;
  return projectId === undefined || target.kind === "project"
    ? {}
    : { projectId };
};

/** Resolves one typed reference in place. */
const resolveTarget = (
  call: CliNodeCall,
  state: Resolving,
  target: Target,
): Effect.Effect<
  Resolving,
  CliArgumentError | ReferenceRefused,
  CliServices
> => {
  const reference = state.tokens[target.index] ?? "";
  if (isExactId(target.kind, reference)) return Effect.succeed(state);
  return Effect.flatMap(
    ask(call, { kind: target.kind, reference, ...scopeOf(state, target) }),
    (result) =>
      result.outcome === "ambiguous"
        ? Effect.fail(ambiguous(target.argument, reference, result))
        : Effect.succeed({
            resolutions: [
              ...state.resolutions,
              resolution(target.argument, result, reference),
            ],
            tokens: state.tokens.with(target.index, result.id),
          }),
  );
};

/** No default exists: the person names the scope; the CLI reports any other Node error. */
const noDefault =
  (group: readonly TreeArgument[]) =>
  ({
    error,
  }: ReferenceRefused): Effect.Effect<
    never,
    CliArgumentError | ReferenceRefused
  > =>
    error.code === "resource_not_found"
      ? Effect.fail(
          new CliArgumentError(
            `Pass ${group.map((argument) => argument.name).join(" or ")}: ${error.message}`,
          ),
        )
      : Effect.fail(new ReferenceRefused({ error }));

/**
 * The scope a required option defaults to: the current folder's Workspace
 * or Project, else the selected Workspace's. A group offering both falls
 * back to the Project when the folder's Workspace is ambiguous.
 */
const resolveDefault = (
  call: CliNodeCall,
  group: readonly TreeArgument[],
  path: string | undefined,
): Effect.Effect<
  CliResolution,
  CliArgumentError | ReferenceRefused,
  CliServices
> => {
  const names = new Set(group.map((argument) => argument.name));
  const askDefault = (kind: "project" | "workspace") =>
    ask(call, { kind, ...(path === undefined ? {} : { path }) }).pipe(
      Effect.catchTag("ReferenceRefused", noDefault(group)),
    );
  const settle = (kind: "project" | "workspace", result: ResolveResult) =>
    result.outcome === "resolved"
      ? Effect.succeed(resolution(`--${kind}`, result))
      : Effect.fail(ambiguous(`--${kind}`, undefined, result));
  const project = Effect.flatMap(askDefault("project"), (result) =>
    settle("project", result),
  );
  if (!names.has("--workspace")) return project;
  return Effect.flatMap(askDefault("workspace"), (result) =>
    result.outcome === "ambiguous" && names.has("--project")
      ? project
      : settle("workspace", result),
  );
};

const SOURCES: Readonly<Record<CliResolution["match"], string>> = {
  id: "its ID",
  name: "its name",
  path: "the current folder",
  prefix: "its ID prefix",
  selection: "the selected Workspace",
};

/** What a person reads on standard error: each resolved argument and why. */
export const describeResolution = (item: CliResolution): string =>
  `${item.argument}: ${item.id}${item.label === undefined ? "" : ` (${item.label})`} from ${SOURCES[item.match]}\n`;

export type LeafArguments = {
  readonly context: CommandContext;
  /** The folder the CLI runs in, for the local Node. */
  readonly cwd?: string;
  readonly tokens: readonly string[];
  readonly usage: string;
};

/** Every typed reference, Projects first so a Session or Workspace resolves inside one. */
const resolveTargets = (
  call: CliNodeCall,
  tokens: readonly string[],
  targets: readonly Target[],
) => {
  const initial: Resolving = { resolutions: [], tokens };
  return Effect.reduce(
    targets.toSorted(
      (left, right) =>
        Number(right.kind === "project") - Number(left.kind === "project"),
    ),
    () => initial,
    (state, target) => resolveTarget(call, state, target),
  );
};

/** Appends the default scope a required option lacks. */
const withDefault = (
  call: CliNodeCall,
  group: readonly TreeArgument[] | undefined,
  path: string | undefined,
) => {
  return (state: Resolving) =>
    group === undefined
      ? Effect.succeed(state)
      : Effect.map(
          resolveDefault(call, group, path),
          (fallback): Resolving => ({
            resolutions: [...state.resolutions, fallback],
            tokens: [...state.tokens, fallback.argument, fallback.id],
          }),
        );
};

/** The token walk as an Effect: an option error is the leaf's usage error. */
const locate = (
  arguments_: readonly TreeArgument[],
  tokens: readonly string[],
) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("The command arguments are invalid."),
    try: () => locateTargets(arguments_, tokens),
  });

/**
 * Turns every reference a leaf takes into the exact ID the Node resolves (a
 * full ID passes unchanged) and fills a missing required scope from the
 * current folder or the selected Workspace, so the command sends exact IDs.
 * A remote Node never receives this machine's folder.
 */
export const resolveLeafArguments = ({
  context,
  cwd,
  tokens,
  usage,
}: LeafArguments): Effect.Effect<
  ResolvedArguments,
  CliArgumentError,
  CliServices
> => {
  const { call } = context.dependencies;
  if (call === undefined)
    return Effect.succeed({ ok: true, resolutions: [], tokens });
  const { args } = parseUsage(usage);
  const path = context.node === undefined ? cwd : undefined;
  return locate(args, tokens).pipe(
    Effect.flatMap(({ given, targets }) =>
      resolveTargets(call, tokens, targets).pipe(
        Effect.flatMap(withDefault(call, missingScope(args, given), path)),
      ),
    ),
    Effect.map((state): ResolvedArguments => ({ ok: true, ...state })),
    Effect.catchTag("ReferenceRefused", ({ error }) =>
      Effect.succeed({
        exitCode: reportError(error, context),
        ok: false as const,
      }),
    ),
  );
};

export type PreparedLeaf =
  | {
      readonly context: CommandContext;
      readonly ok: true;
      readonly tokens: readonly string[];
    }
  | { readonly exitCode: number; readonly ok: false };

/**
 * The leaf's tokens with exact IDs, and its context carrying what changed:
 * a person reads each resolution on standard error, JSON gets `resolved`.
 */
export const prepareLeaf = (
  input: LeafArguments,
): Effect.Effect<PreparedLeaf, CliArgumentError, CliServices> =>
  Effect.map(resolveLeafArguments(input), (outcome): PreparedLeaf => {
    if (!outcome.ok) return outcome;
    const changed = outcome.resolutions.filter((item) => item.match !== "id");
    const { context } = input;
    if (!context.json)
      changed.forEach((item) => {
        context.io.stderr(describeResolution(item));
      });
    return {
      context:
        changed.length === 0 ? context : { ...context, resolved: changed },
      ok: true,
      tokens: outcome.tokens,
    };
  });

/** The folder the command runs in: the I/O's, else the process's; none when it no longer exists. */
export const workingFolder = (cwd: string | undefined): string | undefined => {
  if (cwd !== undefined) return cwd;
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
};
