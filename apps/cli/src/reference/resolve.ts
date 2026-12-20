import type {
  LocalNodeCallParameters,
  LocalNodeCallResult,
  ProtocolError,
} from "@maiaos/sdk";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

import {
  type ArgumentToken,
  cell,
  CliArgumentError,
  type CliResolution,
  type CliServices,
  type CommandContext,
  LOCAL_NODE,
  parseOptionsWith,
  reportError,
  tokenizeArguments,
} from "../command-line/index.js";
import {
  parseUsage,
  REFERENCE_PLACEHOLDER,
  type TreeArgument,
} from "../command-tree/usage/index.js";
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

/** The Node refused a resolution, or answered another resource; the CLI reports it. */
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
/** The most distinct references one command resolves. */
const MAX_REFERENCES = 32;
/** The scope options a command defaults and the flag that widens one. */
const SCOPE_NAMES: ReadonlySet<string> = new Set([
  "--all",
  "--project",
  "--workspace",
]);

const isKind = (value: string): value is Kind => Object.hasOwn(NOUNS, value);

/** `<session-id>`, `<recipient-session-id>` and `<connection>` name a resource of that kind. */
const kindOf = (placeholder: string | undefined): Kind | undefined => {
  const word = REFERENCE_PLACEHOLDER.exec(placeholder ?? "")?.[1] ?? "";
  return isKind(word) ? word : undefined;
};

/** A full ID needs no resolution, works under a Session credential and routes to its Node. */
export const isExactId = (kind: string, value: string): boolean =>
  new RegExp(`^${kind}_[0-9a-f]{32}$`, "u").test(value);

type Target = {
  readonly argument: string;
  readonly index: number;
  /** Written `--name=value`: the value follows `=` in its token. */
  readonly inline: boolean;
  readonly kind: Kind;
  readonly reference: string;
};

type Grammar = {
  /** Every value option; a compare-and-set `--expected-*` guard names no kind. */
  readonly options: ReadonlyMap<string, Kind | undefined>;
  readonly positionals: readonly TreeArgument[];
};

const grammarOf = (arguments_: readonly TreeArgument[]): Grammar => ({
  options: new Map(
    arguments_.flatMap((argument) =>
      argument.name.startsWith("--") && argument.value !== undefined
        ? [
            [
              argument.name,
              argument.name.startsWith("--expected-")
                ? undefined
                : kindOf(argument.value),
            ] as const,
          ]
        : [],
    ),
  ),
  positionals: arguments_.filter((argument) => argument.name.startsWith("<")),
});

/** Value options whose usage ends in `...` may repeat; their values join. */
const repeatableOf = (arguments_: readonly TreeArgument[]): Set<string> =>
  new Set(
    arguments_.flatMap((argument) =>
      argument.name.startsWith("--") && argument.value?.includes("...") === true
        ? [argument.name]
        : [],
    ),
  );

/** The usage slot of the n-th positional; past the last slot, a repeated last slot. */
const slotOf = (grammar: Grammar, position: number) => {
  const { positionals } = grammar;
  const last = positionals.at(-1);
  return positionals[position] ?? (last?.repeated === true ? last : undefined);
};

const valueOf = (token: string, inline: boolean): string =>
  inline ? token.slice(token.indexOf("=") + 1) : token;

type Placed = Exclude<ArgumentToken, { readonly kind: "flag" }>;

type Located = {
  readonly argument: string;
  readonly index: number;
  readonly inline: boolean;
  readonly kind?: Kind;
};

/** Where one non-flag token belongs: a value option, or its positional slot. */
const placeOf = (grammar: Grammar, role: Placed, position: number): Located => {
  if (role.kind === "value") {
    const kind = grammar.options.get(role.name);
    return {
      argument: role.name,
      index: role.index,
      inline: role.inline,
      ...(kind === undefined ? {} : { kind }),
    };
  }
  const slot = slotOf(grammar, position);
  const kind = kindOf(slot?.name);
  return {
    argument: slot?.name ?? "",
    index: role.index,
    inline: false,
    ...(kind === undefined ? {} : { kind }),
  };
};

type Placement = Located & { readonly reference: string };

/** Every non-flag token: the argument it fills, where it sits and its value. */
const placementsOf = (
  grammar: Grammar,
  tokens: readonly string[],
  roles: readonly ArgumentToken[],
): readonly Placement[] => {
  const kept = roles.filter((role): role is Placed => role.kind !== "flag");
  const positionals: readonly Placed[] = kept.filter(
    (role) => role.kind === "positional",
  );
  return kept.map((role) => {
    const place = placeOf(grammar, role, positionals.indexOf(role));
    return {
      ...place,
      reference: valueOf(tokens[role.index] ?? "", place.inline),
    };
  });
};

/** The resource references among the placements. */
const targetsOf = (placements: readonly Placement[]): readonly Target[] =>
  placements.flatMap((place) => {
    const { kind } = place;
    return kind === undefined ? [] : [{ ...place, kind }];
  });

const flagsOf = (arguments_: readonly TreeArgument[]): ReadonlySet<string> =>
  new Set(
    arguments_.flatMap((argument) =>
      argument.name.startsWith("--") && argument.value === undefined
        ? [argument.name]
        : [],
    ),
  );

/**
 * The options present and the references to resolve. An unknown, repeated or
 * valueless option is a usage error before any request.
 */
const locate = (
  arguments_: readonly TreeArgument[],
  tokens: readonly string[],
) =>
  Effect.try({
    catch: (error) =>
      error instanceof CliArgumentError
        ? error
        : new CliArgumentError("The command arguments are invalid."),
    try: () => {
      const grammar = grammarOf(arguments_);
      const valueOptions = new Set(grammar.options.keys());
      const end = tokens.indexOf("--");
      parseOptionsWith(end === -1 ? tokens : tokens.slice(0, end), {
        allowed: valueOptions,
        allowedFlags: flagsOf(arguments_),
        repeatable: repeatableOf(arguments_),
      });
      const roles = tokenizeArguments(tokens, valueOptions);
      const placements = placementsOf(grammar, tokens, roles);
      return {
        given: new Set(
          roles.flatMap((role) => ("name" in role ? [role.name] : [])),
        ),
        placements,
        targets: targetsOf(placements),
      };
    },
  });

/**
 * The value the tokens give one argument of the usage, a value option or a
 * positional, if any. A malformed command is a usage error before any request.
 */
export const argumentValue = (
  usage: string,
  tokens: readonly string[],
  argument: string,
): Effect.Effect<string | undefined, CliArgumentError> =>
  Effect.map(
    locate(parseUsage(usage).args, tokens),
    ({ placements }) =>
      placements.find((place) => place.argument === argument)?.reference,
  );

/**
 * A required scope option missing from the command: its required group
 * (alternatives that are themselves required) has no member present.
 */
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
      : arguments_.filter(
          (argument) =>
            argument.oneOf === scope.oneOf && argument.required === true,
        );
  return group.some((argument) => given.has(argument.name)) ? undefined : group;
};

const labelled = (id: string, label: string | undefined): string =>
  label === undefined ? id : `${id} (${cell(label)})`;

const ambiguous = (
  argument: string,
  reference: string | undefined,
  result: Ambiguous,
): CliArgumentError =>
  new CliArgumentError(
    `${reference === undefined ? `The default ${argument}` : `'${cell(reference)}'`} matches ${String(result.candidates.length)} ${NOUNS[result.kind]}s: ${result.candidates
      .map((candidate) => labelled(candidate.id, candidate.label))
      .join(", ")}. Pass ${argument} with a full ID.`,
  );

const foreignAnswer = () =>
  new ReferenceRefused({
    error: {
      code: "internal_error",
      message: "The Node resolved a reference to another kind of resource.",
      retryable: false,
    },
  });

/** One Node read; the answer must be of the kind asked for. */
const ask = (
  call: CliNodeCall,
  parameters: ResolveParameters,
): Effect.Effect<ResolveResult, ReferenceRefused, CliServices> =>
  Effect.flatMap(call("reference.resolve", parameters), (result) => {
    if (!result.ok)
      return Effect.fail(new ReferenceRefused({ error: result.error }));
    const answer = result.value;
    const matches =
      answer.kind === parameters.kind &&
      (answer.outcome === "ambiguous" ||
        answer.id.startsWith(`${parameters.kind}_`));
    return matches ? Effect.succeed(answer) : Effect.fail(foreignAnswer());
  });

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
  /** Answers already read, so one reference costs one request. */
  readonly answers: ReadonlyMap<string, ResolveResult>;
  readonly resolutions: readonly CliResolution[];
  /** The Project a Session or Workspace reference resolves inside. */
  readonly scope?: string;
  readonly tokens: readonly string[];
};

const scoped = (kind: Kind, scope: string | undefined) =>
  scope === undefined || (kind !== "session" && kind !== "workspace")
    ? {}
    : { projectId: scope };

/** The Node's answer for a reference, read once per command. */
const answerFor = (
  call: CliNodeCall,
  state: Resolving,
  parameters: ResolveParameters,
): Effect.Effect<
  { readonly answer: ResolveResult; readonly key: string },
  CliArgumentError | ReferenceRefused,
  CliServices
> => {
  const key = JSON.stringify(parameters);
  const known = state.answers.get(key);
  if (known !== undefined) return Effect.succeed({ answer: known, key });
  if (state.answers.size >= MAX_REFERENCES)
    return Effect.fail(
      new CliArgumentError(
        `A command resolves at most ${String(MAX_REFERENCES)} references.`,
      ),
    );
  return Effect.map(ask(call, parameters), (answer) => ({ answer, key }));
};

const rewrite = (state: Resolving, target: Target, id: string) =>
  state.tokens.with(
    target.index,
    target.inline ? `${target.argument}=${id}` : id,
  );

/** A full ID resolves to itself, and a Project's sets the scope. */
const exact = (state: Resolving, target: Target): Resolving => ({
  ...state,
  resolutions: [
    ...state.resolutions,
    {
      argument: target.argument,
      id: target.reference,
      kind: target.kind,
      match: "id",
    },
  ],
  ...(target.kind === "project" ? { scope: target.reference } : {}),
});

/** Records a resolved reference and writes its exact ID into the tokens. */
const accept = (
  state: Resolving,
  target: Target,
  found: { readonly answer: Resolved; readonly key: string },
): Resolving => ({
  ...state,
  answers: new Map(state.answers).set(found.key, found.answer),
  resolutions: [
    ...state.resolutions,
    resolution(target.argument, found.answer, target.reference),
  ],
  ...(target.kind === "project" ? { scope: found.answer.id } : {}),
  tokens: rewrite(state, target, found.answer.id),
});

/** Resolves one typed reference in place; a full ID needs no request. */
const resolveTarget = (
  call: CliNodeCall,
  state: Resolving,
  target: Target,
): Effect.Effect<
  Resolving,
  CliArgumentError | ReferenceRefused,
  CliServices
> => {
  if (isExactId(target.kind, target.reference))
    return Effect.succeed(exact(state, target));
  const parameters = {
    kind: target.kind,
    reference: target.reference,
    ...scoped(target.kind, state.scope),
  };
  return Effect.flatMap(
    answerFor(call, state, parameters),
    ({ answer, key }) =>
      answer.outcome === "ambiguous"
        ? Effect.fail(ambiguous(target.argument, target.reference, answer))
        : Effect.succeed(accept(state, target, { answer, key })),
  );
};

const resolveEach = (
  call: CliNodeCall,
  initial: Resolving,
  targets: readonly Target[],
) =>
  Effect.reduce(
    targets,
    () => initial,
    (state, target) => resolveTarget(call, state, target),
  );

/** The next command in a repository no Project holds yet (UXF-8-r1). */
const REGISTER_NEXT = "Or run 'maia project register .' in the repository.";

/** No default exists: the person names the scope or registers the folder; the CLI reports any other Node error. */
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
            `Pass ${group
              .map((argument) => argument.name)
              .filter((name) => SCOPE_NAMES.has(name))
              .join(" or ")}: ${error.message} ${REGISTER_NEXT}`,
          ),
        )
      : Effect.fail(new ReferenceRefused({ error }));

/** The second default when the first has none; the first's error when neither does. */
const orElse = <TValue, TError, TServices>(
  first: Effect.Effect<TValue, CliArgumentError | TError, TServices>,
  second: Effect.Effect<TValue, CliArgumentError | TError, TServices>,
) =>
  Effect.catchTag(first, "CliArgumentError", (missing) =>
    Effect.catchTag(second, "CliArgumentError", () => Effect.fail(missing)),
  );

/**
 * The scope a required option defaults to: the current folder's Workspace
 * or Project, else the selected Workspace's. A group offering both falls
 * back to the Project when the folder's Workspace is ambiguous or missing.
 */
const resolveDefault = (
  call: CliNodeCall,
  group: readonly TreeArgument[],
  path: string | undefined,
): Effect.Effect<
  Resolved,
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
      ? Effect.succeed(result)
      : Effect.fail(ambiguous(`--${kind}`, undefined, result));
  const project = Effect.flatMap(askDefault("project"), (result) =>
    settle("project", result),
  );
  if (!names.has("--workspace")) return project;
  const workspace = Effect.flatMap(askDefault("workspace"), (result) =>
    result.outcome === "ambiguous" && names.has("--project")
      ? project
      : settle("workspace", result),
  );
  return names.has("--project") ? orElse(workspace, project) : workspace;
};

/** Inserts the default scope option before `--`, and scopes later references to its Project. */
const withDefault = (
  call: CliNodeCall,
  group: readonly TreeArgument[] | undefined,
  path: string | undefined,
) => {
  return (state: Resolving) => {
    if (group === undefined) return Effect.succeed(state);
    return Effect.map(
      resolveDefault(call, group, path),
      (fallback): Resolving => {
        const argument = `--${fallback.kind}`;
        const end = state.tokens.indexOf("--");
        const at = end === -1 ? state.tokens.length : end;
        return {
          ...state,
          resolutions: [...state.resolutions, resolution(argument, fallback)],
          scope: fallback.kind === "project" ? fallback.id : fallback.projectId,
          tokens: state.tokens.toSpliced(at, 0, argument, fallback.id),
        };
      },
    );
  };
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
  `${item.argument}: ${labelled(item.id, item.label)} from ${SOURCES[item.match]}\n`;

export type LeafArguments = {
  readonly context: CommandContext;
  /** The folder the CLI runs in, for the local Node. */
  readonly cwd?: string;
  readonly tokens: readonly string[];
  readonly usage: string;
};

const plan = (
  group: readonly TreeArgument[] | undefined,
  path: string | undefined,
  targets: readonly Target[],
) => ({
  ...(group === undefined ? {} : { group }),
  ...(path === undefined ? {} : { path }),
  targets,
});

/** Projects first, then the default scope, then the other references inside that Project. */
const resolveAll = (
  call: CliNodeCall,
  tokens: readonly string[],
  plan: {
    readonly group?: readonly TreeArgument[];
    readonly path?: string;
    readonly targets: readonly Target[];
  },
) => {
  const initial: Resolving = { answers: new Map(), resolutions: [], tokens };
  const isProject = (target: Target) => target.kind === "project";
  return resolveEach(call, initial, plan.targets.filter(isProject)).pipe(
    Effect.flatMap(withDefault(call, plan.group, plan.path)),
    Effect.flatMap((state) =>
      resolveEach(
        call,
        state,
        plan.targets.filter((target) => !isProject(target)),
      ),
    ),
  );
};

/**
 * An attached command speaks for its Session through this machine's
 * invocation channel, which cannot resolve names: it takes exact IDs.
 */
const unresolved = (tokens: readonly string[]): Resolving => ({
  answers: new Map(),
  resolutions: [],
  tokens,
});

/** A refusal the CLI reports with the Node's error and its exit code. */
const reported =
  (context: CommandContext) =>
  ({ error }: ReferenceRefused) =>
    Effect.succeed<ResolvedArguments>({
      exitCode: reportError(error, context),
      ok: false,
    });

const settled = ({ resolutions, tokens }: Resolving): ResolvedArguments => ({
  ok: true,
  resolutions,
  tokens,
});

/**
 * Turns every reference a leaf takes into the exact ID the Node resolves (a
 * full ID passes unchanged) and fills a missing required scope from the
 * current folder or the selected Workspace, so the command sends exact IDs.
 * Projects resolve first, then the default scope, then the other references
 * inside that Project. A remote Node never receives this machine's folder.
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
  if (call === undefined) return Effect.succeed(settled(unresolved(tokens)));
  const { args } = parseUsage(usage);
  const path =
    context.node === undefined || context.node === LOCAL_NODE ? cwd : undefined;
  return locate(args, tokens).pipe(
    Effect.flatMap(({ given, targets }) =>
      given.has("--attached")
        ? Effect.succeed(unresolved(tokens))
        : resolveAll(
            call,
            tokens,
            plan(missingScope(args, given), path, targets),
          ),
    ),
    Effect.map(settled),
    Effect.catchTag("ReferenceRefused", reported(context)),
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
 * a person reads each resolution on standard error, JSON gets `resolved`
 * after the Node a route chose.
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
        changed.length === 0
          ? context
          : { ...context, resolved: [...(context.resolved ?? []), ...changed] },
      ok: true,
      tokens: outcome.tokens,
    };
  });

const currentFolder = (): string | undefined => {
  try {
    return process.cwd();
  } catch {
    return undefined;
  }
};

/**
 * The folder the command runs in, the I/O's else the process's, as an
 * absolute POSIX path; none when it no longer exists or is not one (a
 * Windows path), so the Node uses the selected Workspace.
 */
export const workingFolder = (cwd?: string): string | undefined => {
  const folder = cwd ?? currentFolder();
  return folder?.startsWith("/") === true ? folder : undefined;
};
