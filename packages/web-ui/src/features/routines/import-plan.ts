import {
  type LocalNodeClient,
  MAX_ROUTINE_PAGE_SIZE,
  type Routine,
} from "@maiaos/sdk";
import { Effect } from "effect";

import { type Fault, readOnce } from "../../host/index.js";

import type { RoutineDraft, RoutineScheduleInput } from "./operations.js";
import {
  ANY_HOST,
  type ImportRefusal,
  type MappedRoutine,
  mapRoutineFile,
  MAX_FILE_BYTES,
  parseRoutineFile,
  plain,
  refusal,
} from "./portable.js";

/** Most routine files one import takes. */
export const MAX_ROUTINE_FILES = 50;

const EXTENSION = ".json";
const LIVE_STATES = ["active", "paused"] as const;

/** A file the person chose: its name, and its text unless the file is over the size limit or unreadable. */
export type ChosenFile = {
  readonly name: string;
  readonly text?: string;
};

const UNREADABLE = "unreadable";

const readText = (file: File) =>
  file.size > MAX_FILE_BYTES
    ? Effect.fail(UNREADABLE)
    : Effect.tryPromise({
        catch: () => UNREADABLE,
        try: () => file.text(),
      });

const readFile = (file: File): Effect.Effect<ChosenFile> =>
  Effect.match(readText(file), {
    onFailure: () => ({ name: file.name }),
    onSuccess: (text) => ({ name: file.name, text }),
  });

/** Reads each chosen file once, in order. Nothing leaves the browser. */
export const readChosen = (
  files: readonly File[],
): Effect.Effect<readonly ChosenFile[]> => Effect.all(files.map(readFile));

/** What the plan shows of one routine file: what it would create, or why it cannot import. */
export type PlanEntry =
  | {
      readonly file: string;
      readonly kind: "ready";
      readonly mapped: MappedRoutine;
      readonly name: string;
    }
  | {
      readonly file: string;
      readonly kind: "refused";
      readonly name: string;
      readonly refusal: ImportRefusal;
    };

/** What a plan needs beyond the files: the Project, and the label of the Node the panel addresses. */
export type PlanOptions = {
  readonly nodeLabel: string;
  readonly projectId: string;
};

/** A file runs here when it names no host or names this Node. */
const checkHost = (
  host: string,
  nodeLabel: string,
): Effect.Effect<void, ImportRefusal> =>
  host === ANY_HOST || host === nodeLabel
    ? Effect.void
    : refusal(
        "host_mismatch",
        `Runs on host ${plain(host)}; import it on that Node or set host to any.`,
      );

const nameOf = (file: string): string =>
  file.endsWith(EXTENSION) ? file.slice(0, -EXTENSION.length) : file;

/** One routine file among the files chosen: its place in the routine files, and every chosen file. */
type Position = {
  readonly chosen: readonly ChosenFile[];
  readonly file: ChosenFile;
  readonly index: number;
};

const mapFile = (
  { chosen, file, index }: Position,
  { nodeLabel, projectId }: PlanOptions,
): Effect.Effect<MappedRoutine, ImportRefusal> =>
  Effect.gen(function* () {
    if (index >= MAX_ROUTINE_FILES)
      return yield* refusal(
        "file_invalid",
        `An import takes at most ${String(MAX_ROUTINE_FILES)} routine files; import the rest in another batch.`,
      );
    if (file.text === undefined)
      return yield* refusal(
        "file_invalid",
        `The file must be UTF-8 text of at most ${String(MAX_FILE_BYTES)} bytes.`,
      );
    const parsed = yield* parseRoutineFile(file.text, file.name);
    const body = chosen.find(({ name }) => name === parsed.promptFile)?.text;
    if (body === undefined)
      return yield* refusal(
        "prompt_missing",
        `The prompt file ${plain(parsed.promptFile)} is not among the selected files, or cannot be read.`,
      );
    const mapped = yield* mapRoutineFile(parsed, body, { projectId });
    yield* checkHost(mapped.host, nodeLabel);
    return mapped;
  });

const entryOf = (
  position: Position,
  options: PlanOptions,
): Effect.Effect<PlanEntry> =>
  Effect.match(mapFile(position, options), {
    onFailure: (error): PlanEntry => ({
      file: position.file.name,
      kind: "refused",
      name: nameOf(position.file.name),
      refusal: error,
    }),
    onSuccess: (mapped): PlanEntry => ({
      file: position.file.name,
      kind: "ready",
      mapped,
      name: mapped.draft.name,
    }),
  });

/**
 * One entry per selected `.json` routine file, in the order chosen: mapped
 * onto a create draft, or refused with the reason. The other selected files
 * are the prompt files the routine files name. Nothing here reaches the Node.
 */
export const planOf = (
  chosen: readonly ChosenFile[],
  options: PlanOptions,
): Effect.Effect<readonly PlanEntry[]> =>
  Effect.all(
    chosen
      .filter(({ name }) => name.endsWith(EXTENSION))
      .map((file, index) => entryOf({ chosen, file, index }, options)),
  );

/** What the Node holds of a live Routine: the definition to compare a file with. */
export type LiveRoutine = Pick<Routine, "template"> & {
  readonly schedule: RoutineScheduleInput;
};

type Fields = Readonly<Record<string, string | undefined>>;

/** Whether two records hold the same fields; an absent field equals an undefined one. */
const sameFields = (left: Fields, right: Fields): boolean =>
  [...new Set([...Object.keys(left), ...Object.keys(right)])].every(
    (key) => left[key] === right[key],
  );

/**
 * Whether a live Routine already holds what a draft asks for: the same
 * schedule and template, in any state, as the CLI's routine import compares
 * them. An absent mode is `new`.
 */
export const holdsDefinition = (
  live: LiveRoutine,
  draft: RoutineDraft,
): boolean =>
  sameFields(live.schedule, draft.schedule) &&
  sameFields(
    { ...live.template, mode: live.template.mode ?? "new" },
    { ...draft.template, mode: "new" },
  );

/** The most pages one state reads: a Project holds a bounded number of live Routines, so a Node that keeps answering a cursor stops here. */
const MAX_PAGES = 20;

type StateQuery = {
  readonly projectId: string;
  readonly state: Routine["state"];
};

/** One page of the Routines of one state. */
const readPage = (
  client: LocalNodeClient,
  query: StateQuery,
  afterCursor: string | undefined,
) =>
  readOnce((options) =>
    client.listRoutines(
      {
        ...query,
        limit: MAX_ROUTINE_PAGE_SIZE,
        ...(afterCursor === undefined ? {} : { afterCursor }),
      },
      options,
    ),
  );

/** The Routines of one state, across every page the Node serves, up to `pagesLeft` pages. */
const readState = (
  client: LocalNodeClient,
  query: StateQuery,
  {
    afterCursor,
    pagesLeft,
  }: { readonly afterCursor?: string; readonly pagesLeft: number },
): Effect.Effect<readonly Routine[], Fault> =>
  Effect.flatMap(
    readPage(client, query, afterCursor),
    ({ items, nextCursor }) =>
      nextCursor === undefined || pagesLeft <= 1
        ? Effect.succeed(items)
        : Effect.map(
            readState(client, query, {
              afterCursor: nextCursor,
              pagesLeft: pagesLeft - 1,
            }),
            (rest) => [...items, ...rest],
          ),
  );

/**
 * The live Routines of a Project by name: active and paused ones, every page of
 * each. A disabled Routine frees its name, as in the CLI's routine import.
 */
export const liveRoutines = (
  client: LocalNodeClient,
  projectId: string,
): Effect.Effect<ReadonlyMap<string, LiveRoutine>, Fault> =>
  Effect.all(
    LIVE_STATES.map((state) =>
      readState(client, { projectId, state }, { pagesLeft: MAX_PAGES }),
    ),
  ).pipe(
    Effect.map(
      (states) =>
        new Map(
          states
            .flat()
            .map((routine): [string, LiveRoutine] => [routine.name, routine]),
        ),
    ),
  );
