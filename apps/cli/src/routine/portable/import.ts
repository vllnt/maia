import { basename, resolve } from "node:path";

import {
  MAX_ROUTINE_PAGE_SIZE,
  type ProtocolError,
  type Routine,
  type RoutineCreateConfirmParameters,
  type RoutineCreateConfirmResult,
  type RoutineCreatePreviewParameters,
  type RoutineCreatePreviewResult,
  type RoutineListParameters,
  type RoutineListResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  cell,
  type OutputContext,
  reportError,
  writeSuccess,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  LOCAL_NODE,
  parseOptions,
} from "../../command-line/input/index.js";
import {
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import type { CliNodeEffect, CliNodeResult } from "../../local-node/index.js";

import { type FileOptions, mapFile, routineFiles } from "./import-files.js";
import {
  type CliRoutineImport,
  formatRoutineImport,
  type RoutineImportEntry,
} from "./import-output.js";
import {
  ANY_HOST,
  holdsDefinition,
  type ImportRefusal,
  type MappedRoutine,
  refusal,
} from "./portable.js";

/** Exit code of an import that left a file unimported, as `session import` ends. */
const IMPORT_INCOMPLETE = 1;
const LIVE_STATES = ["active", "paused"] as const;

const missing = () => Effect.die(new Error("Missing routine client."));

type CliServices = SecureRandom.SecureRandom;

type CommandEffect = Effect.Effect<number, CliArgumentError, CliServices>;

/** The routine operations an import calls, as the routine client gives them. */
type RoutineOperations = {
  readonly confirmRoutineCreate: (
    input: RoutineCreateConfirmParameters,
  ) => CliNodeEffect<RoutineCreateConfirmResult>;
  readonly listRoutines: (
    input: RoutineListParameters,
  ) => CliNodeEffect<RoutineListResult>;
  readonly previewRoutineCreate: (
    input: RoutineCreatePreviewParameters,
  ) => CliNodeEffect<RoutineCreatePreviewResult>;
};

/**
 * What an import needs of the CLI's context, kept structural so this folder
 * stays out of the command-tree cycle.
 */
type CommandContext = OutputContext & {
  readonly dependencies: Partial<RoutineOperations>;
  readonly node?: string;
};

/** The command bound to the Node a name addresses; undefined when no known Node has the name. */
type BindNode = (
  name: string,
) => Effect.Effect<CommandContext | undefined, never, CliServices>;

/** The Node a file runs on, and the command bound to it. */
type Target = { readonly context: CommandContext; readonly node: string };

type Refused = {
  readonly error: ImportRefusal;
  readonly file: string;
  readonly kind: "refused";
  readonly name: string;
};

/** A routine mapped onto a create input and placed on its Node. */
export type Ready = {
  readonly file: string;
  readonly kind: "ready";
  readonly mapped: MappedRoutine;
  readonly name: string;
  readonly target: Target;
};

/** A file mapped and placed on a Node, or the reason it cannot import. */
type Draft = Ready | Refused;

/** A routine to create: the confirmation of its preview, once the Node issued one. */
type Confirmation = {
  readonly context: CommandContext;
  readonly index: number;
  readonly parameters: RoutineCreateConfirmParameters;
};

/** What a person or `--json` sees, and what `--yes` confirms. */
type Plan = {
  readonly confirmations: readonly Confirmation[];
  readonly entries: readonly RoutineImportEntry[];
};

type Result = CliRoutineImport["result"];

/** The Node the command addresses. */
const addressed = (context: CommandContext): Target => ({
  context,
  node: context.node ?? LOCAL_NODE,
});

/**
 * A routine another command already mapped onto a create input, placed on the
 * addressed Node: what `classify` takes when the routine comes from no file
 * of the portable format.
 */
export const readyOf = (
  context: CommandContext,
  {
    input,
    name,
  }: { readonly input: MappedRoutine["input"]; readonly name: string },
): Ready => ({
  file: name,
  kind: "ready",
  mapped: { collect: 0, host: ANY_HOST, ignored: [], input },
  name,
  target: addressed(context),
});

/** The Node a file's `host` names: the addressed one for `any`, else the known Node of that name. */
const targetFor = (
  context: CommandContext,
  host: string,
  bindNode: BindNode,
): Effect.Effect<Target, ImportRefusal, CliServices> => {
  if (host === ANY_HOST || host === context.node)
    return Effect.succeed(addressed(context));
  if (context.node !== undefined)
    return refusal(
      "host_mismatch",
      `The routine runs on Node ${cell(host)}, but this command addresses Node ${context.node}.`,
    );
  return Effect.flatMap(
    bindNode(host),
    (bound): Effect.Effect<Target, ImportRefusal, CliServices> =>
      bound === undefined
        ? refusal(
            "host_unknown",
            `No Node named ${cell(host)} is known; 'maia node list' names them.`,
          )
        : Effect.succeed({ context: bound, node: host }),
  );
};

const draftOf = (
  path: string,
  place: (host: string) => Effect.Effect<Target, ImportRefusal, CliServices>,
  options: FileOptions,
): Effect.Effect<Draft, never, CliServices> => {
  const file = basename(path);
  const name = basename(path, ".json");
  return mapFile(path, options).pipe(
    Effect.flatMap((mapped) =>
      Effect.map(place(mapped.host), (target): Draft => ({
        file,
        kind: "ready",
        mapped,
        name,
        target,
      })),
    ),
    Effect.catch((error: ImportRefusal) =>
      Effect.succeed<Draft>({ error, file, kind: "refused", name }),
    ),
  );
};

/** The second file of an id refuses: two routines cannot share a name. */
const withoutRepeats = (drafts: readonly Draft[]): readonly Draft[] =>
  drafts.map((draft, index) =>
    draft.kind === "ready" &&
    drafts.slice(0, index).some(({ name }) => name === draft.name)
      ? {
          error: {
            code: "file_invalid",
            message: "Another file of this import has the same routine id.",
          },
          file: draft.file,
          kind: "refused",
          name: draft.name,
        }
      : draft,
  );

/** The Project's live routines on one Node. Names are unique among them; disabled routines do not count. */
export const listLive = (
  context: CommandContext,
  projectId: string,
): CliNodeEffect<readonly Routine[]> =>
  Effect.forEach(
    LIVE_STATES,
    (state) =>
      context.dependencies.listRoutines?.({
        limit: MAX_ROUTINE_PAGE_SIZE,
        projectId,
        state,
      }) ?? missing(),
  ).pipe(
    Effect.map((answers) => {
      const failed = answers.flatMap((answer) => (answer.ok ? [] : [answer]));
      return (
        failed[0] ?? {
          ok: true as const,
          value: answers.flatMap((answer) =>
            answer.ok ? answer.value.items : [],
          ),
        }
      );
    }),
  );

/** The distinct Nodes of the ready files other than the addressed one. */
const othersOf = (
  drafts: readonly Draft[],
  addressed: string,
): readonly Target[] => [
  ...new Map(
    drafts.flatMap((draft) =>
      draft.kind === "ready" && draft.target.node !== addressed
        ? [[draft.target.node, draft.target] as const]
        : [],
    ),
  ).values(),
];

/** The addressed Node and the live routines already read from it. */
type Held = { readonly live: readonly Routine[]; readonly node: string };

/** What each distinct Node of the ready files holds. */
const livesOf = (
  { live, node }: Held,
  drafts: readonly Draft[],
  projectId: string,
): CliNodeEffect<ReadonlyMap<string, readonly Routine[]>> =>
  Effect.gen(function* () {
    const answers = yield* Effect.forEach(othersOf(drafts, node), (target) =>
      Effect.map(
        listLive(target.context, projectId),
        (answer) => [target.node, answer] as const,
      ),
    );
    const failed = answers.flatMap(([, answer]) => (answer.ok ? [] : [answer]));
    return (
      failed[0] ?? {
        ok: true as const,
        value: new Map([
          [node, live],
          ...answers.flatMap(([name, answer]) =>
            answer.ok ? [[name, answer.value] as const] : [],
          ),
        ]),
      }
    );
  });

const failureOf = ({ code, message }: ProtocolError) => ({ code, message });

/** A file's entry before any Node answers: it would create the routine. */
const entryOf = ({
  file,
  mapped,
  name,
  target,
}: Ready): RoutineImportEntry => ({
  action: "create",
  ...(mapped.collect === 0 ? {} : { collect: mapped.collect }),
  file,
  ...(mapped.ignored.length === 0 ? {} : { ignored: mapped.ignored }),
  name,
  node: target.node,
});

/** A file to create, if it needs one, and its entry. */
type Classified = {
  readonly create?: Ready;
  readonly entry: RoutineImportEntry;
};

/** A live routine of the same name and definition leaves the file unchanged; another definition makes it conflict. */
export const classify = (
  draft: Ready,
  live: readonly Routine[],
): Classified => {
  const entry = entryOf(draft);
  const match = live.find(({ name }) => name === draft.name);
  if (match === undefined) return { create: draft, entry };
  return holdsDefinition(match, draft.mapped.input)
    ? { entry: { ...entry, action: "unchanged", routineId: match.id } }
    : {
        entry: {
          ...entry,
          action: "conflict",
          error: {
            code: "routine_conflict",
            message:
              "A live routine has this name and another definition: disable it, then import again.",
          },
          routineId: match.id,
        },
      };
};

type Previewed = {
  readonly confirmation?: Confirmation;
  readonly entry: RoutineImportEntry;
};

/** The entry and confirmation a Node's preview answer gives; a Node that refuses the routine refuses the file. */
const previewedOn = (
  answer: CliNodeResult<RoutineCreatePreviewResult>,
  { create, entry }: Classified & { readonly create: Ready },
  index: number,
): Previewed => {
  if (!answer.ok)
    return {
      entry: { ...entry, action: "refused", error: failureOf(answer.error) },
    };
  return {
    confirmation: {
      context: create.target.context,
      index,
      parameters: {
        ...create.mapped.input,
        inputDigest: answer.value.inputDigest,
        proof: answer.value.proof,
      },
    },
    entry: {
      ...entry,
      nextFires: answer.value.nextFires,
      routineId: answer.value.routineId,
    },
  };
};

/** Previews a routine to create on its own Node. */
const previewed = (
  { create, entry }: Classified,
  index: number,
): Effect.Effect<Previewed, never, CliServices> => {
  if (create === undefined) return Effect.succeed({ entry });
  const { dependencies } = create.target.context;
  return Effect.map(
    dependencies.previewRoutineCreate?.(create.mapped.input) ?? missing(),
    (answer) => previewedOn(answer, { create, entry }, index),
  );
};

const IMPORT_OPTIONS: ReadonlySet<string> = new Set([
  "--connection",
  "--project",
  "--prompts",
]);

/**
 * `routine import <path>...`: the files, the Project they run in, and how it
 * confirms. `--yes` previews each routine again, so `--confirm-stdin` has no
 * preview to take back and fails with a usage error.
 */
const readRoutineImport = (
  tokens: readonly string[],
  context: CommandContext,
) => {
  const parsed = parseOptions(tokens, IMPORT_OPTIONS, new Set(TWO_PHASE_FLAGS));
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin")
    throw new CliArgumentError(
      "Routine import previews each routine again: use '--dry-run' to preview and '--yes' to import.",
    );
  const projectId = parsed.options.get("--project");
  if (projectId === undefined)
    throw new CliArgumentError("Option '--project' is required.");
  if (parsed.positionals.length === 0)
    throw new CliArgumentError("Name at least one routine file or folder.");
  const connectionId = parsed.options.get("--connection");
  const prompts = parsed.options.get("--prompts");
  return {
    mode,
    paths: parsed.positionals,
    projectId,
    ...(connectionId === undefined ? {} : { connectionId }),
    ...(prompts === undefined ? {} : { prompts }),
  };
};

type ImportInput = ReturnType<typeof readRoutineImport>;

const fileOptions = (
  { connectionId, projectId, prompts }: ImportInput,
  cwd: string,
): FileOptions => ({
  projectId,
  ...(connectionId === undefined ? {} : { connectionId }),
  ...(prompts === undefined ? {} : { prompts: resolve(cwd, prompts) }),
});

/** Reads and maps every file, each placed on its Node or refused. */
const draftsOf = (
  input: ImportInput,
  context: CommandContext,
  bindNode: BindNode,
): Effect.Effect<readonly Draft[], CliArgumentError, CliServices> =>
  Effect.gen(function* () {
    const cwd = context.io.cwd ?? process.cwd();
    const files = yield* routineFiles(input.paths, cwd);
    const options = fileOptions(input, cwd);
    const place = (host: string) => targetFor(context, host, bindNode);
    return withoutRepeats(
      yield* Effect.forEach(files, (path) => draftOf(path, place, options)),
    );
  });

/** A refused file keeps its refusal; a ready file meets what its Node holds. */
const stepOf = (
  draft: Draft,
  node: string,
  lives: ReadonlyMap<string, readonly Routine[]>,
): Classified =>
  draft.kind === "refused"
    ? {
        entry: {
          action: "refused",
          error: draft.error,
          file: draft.file,
          name: draft.name,
          node,
        },
      }
    : classify(draft, lives.get(draft.target.node) ?? []);

/**
 * Reads every file, then asks the Nodes: what each Project holds, and a
 * preview of each routine to create. Nothing changes; a file that cannot
 * import, and a name another definition holds, are in the plan.
 */
const planImport = (
  input: ImportInput,
  context: CommandContext,
  bindNode: BindNode,
): Effect.Effect<CliNodeResult<Plan>, CliArgumentError, CliServices> =>
  Effect.gen(function* () {
    const { projectId } = input;
    const node = context.node ?? LOCAL_NODE;
    const live = yield* listLive(context, projectId);
    if (!live.ok) return live;
    const drafts = yield* draftsOf(input, context, bindNode);
    const lives = yield* livesOf({ live: live.value, node }, drafts, projectId);
    if (!lives.ok) return lives;
    const results = yield* Effect.forEach(
      drafts.map((draft) => stepOf(draft, node, lives.value)),
      previewed,
    );
    return {
      ok: true as const,
      value: {
        confirmations: results.flatMap(({ confirmation }) =>
          confirmation === undefined ? [] : [confirmation],
        ),
        entries: results.map(({ entry }) => entry),
      },
    };
  });

const resultOf = (entries: readonly RoutineImportEntry[]): Result => ({
  created: entries.filter(({ action }) => action === "created").length,
  entries,
  unchanged: entries.filter(({ action }) => action === "unchanged").length,
});

/** A file that cannot import, or a name another definition holds, stops the import before any create. */
const blocked = (entries: readonly RoutineImportEntry[]): boolean =>
  entries.some(({ action }) => action === "conflict" || action === "refused");

/** The routine a confirmation created, or the Node's answer to it. */
const settled = (
  entry: RoutineImportEntry,
  answer: CliNodeResult<RoutineCreateConfirmResult> | undefined,
): RoutineImportEntry => {
  if (answer === undefined) return entry;
  return answer.ok
    ? {
        ...entry,
        action: answer.value.delivery === "new" ? "created" : "duplicate",
        routineId: answer.value.routine.id,
      }
    : { ...entry, error: failureOf(answer.error) };
};

/** Confirms each routine with the preview its Node issued; a failure stays on its own file. */
const confirmAll = (
  plan: Plan,
): Effect.Effect<CliNodeResult<Result>, never, CliServices> =>
  Effect.forEach(
    plan.confirmations,
    ({ context, parameters }) =>
      context.dependencies.confirmRoutineCreate?.(parameters) ?? missing(),
  ).pipe(
    Effect.map((answers) => {
      const byIndex = new Map(
        plan.confirmations.map(
          ({ index }, position) => [index, answers[position]] as const,
        ),
      );
      return {
        ok: true as const,
        value: resultOf(
          plan.entries.map((entry, index) =>
            settled(entry, byIndex.get(index)),
          ),
        ),
      };
    }),
  );

/** The first file left undone, as the error `--json` carries beside `ok: false`. */
const incompleteOf = (
  entries: readonly RoutineImportEntry[],
): ProtocolError | undefined => {
  const failed = entries.find(({ error }) => error !== undefined);
  if (failed?.error === undefined) return undefined;
  return {
    code:
      failed.error.code === "outcome_unknown"
        ? "outcome_unknown"
        : "invalid_argument",
    message: `${failed.file}: ${failed.error.message}`,
    retryable: false,
  };
};

const finish = (context: CommandContext, result: Result): number => {
  const error = incompleteOf(result.entries);
  writeSuccess<CliRoutineImport>(
    { command: "routine.import", result },
    error === undefined ? context : { ...context, error, ok: false },
    formatRoutineImport,
  );
  return error === undefined ? 0 : IMPORT_INCOMPLETE;
};

const PROMPT = {
  describe: ({ entries }: Plan): string =>
    formatRoutineImport({
      command: "routine.import",
      result: resultOf(entries),
    }),
  question: "Import these routines?",
};

/**
 * `maia routine import <path>...`: maps routine files in the portable
 * `vllnt.routine/v1` format onto routines of one Project. It plans first, and
 * a file that cannot import or a name another definition holds stops the
 * import before any create; `--yes` then confirms each preview, with a
 * command ID derived from the mapped routine so a retry reuses it.
 */
export const importRoutines = (
  tokens: readonly string[],
  context: CommandContext,
  bindNode: BindNode,
): CommandEffect =>
  Effect.gen(function* () {
    const arguments_ = readRoutineImport(tokens, context);
    const planned = yield* planImport(arguments_, context, bindNode);
    if (!planned.ok) return reportError(planned.error, context);
    const plan = planned.value;
    return yield* runTwoPhase({
      confirm: () => confirmAll(plan),
      context,
      mode: blocked(plan.entries) ? "dry-run" : arguments_.mode,
      preview: () => Effect.succeed({ ok: true as const, value: plan }),
      prompt: PROMPT,
      writeConfirm: (answer) =>
        answer.ok
          ? finish(context, answer.value)
          : reportError(answer.error, context),
      writePreview: (answer) =>
        answer.ok
          ? finish(context, resultOf(answer.value.entries))
          : reportError(answer.error, context),
    });
  });
