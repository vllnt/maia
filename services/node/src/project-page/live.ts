import { Buffer } from "node:buffer";

import {
  type LocalNodeRequestPayload,
  localNodeRequestPayloadSchema,
  type LocalNodeSuccessResult,
  MAX_PROJECT_PAGE_BINDING_ROWS,
  type ProjectPageBlock,
  type ProjectPageLive,
  type ProjectPageShowResult,
} from "@maiaos/protocol";
import { Cause, Effect, Option } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

import type { ProjectPageResult } from "./stored/index.js";

const BOUND_METHODS = [
  "board.task.list",
  "goal.list",
  "inbox.list",
  "pr.status",
  "routine.list",
  "session.list",
] as const;

/** A read a `live` block calls, as the Node builds it for the Page's Project. */
export type BoundReadRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof BOUND_METHODS)[number] }
>;

type BoundResult = Extract<
  ProjectPageLive,
  { readonly result: unknown }
>["result"];

/**
 * Who reads the Page: the read as that reader would call it directly, with
 * its own authorization and scoping, and the Session it acts as, if any.
 */
export type PageReader<TRequirements> = {
  readonly read: (
    request: BoundReadRequest,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError, TRequirements>;
  /** The Session that reads; a `pr.status` block shows its own pull requests. */
  readonly sessionId?: string;
};

/**
 * The bytes the evaluated `live` blocks of one show may add beside the Page,
 * which stays within 768 KiB, so the answer fits its 1 MiB frame.
 */
export const MAX_PROJECT_PAGE_LIVE_BYTES = 192 * 1024;

/** How long one bound read may take before its block reads `deadline_exceeded`; the show never waits on it longer. */
export const LIVE_READ_TIMEOUT = "3 seconds";

type LiveBody = Extract<ProjectPageBlock, { readonly type: "live" }>["body"];

const BOUND_SET: ReadonlySet<string> = new Set(BOUND_METHODS);

/** The read's parameters: the Page's Project, the block's filter and its rows, at most the binding cap. */
const parametersOf = (
  body: LiveBody,
  projectId: string,
  sessionId: string | undefined,
): Readonly<Record<string, unknown>> => {
  const limit = Math.min(
    body.params?.limit ?? MAX_PROJECT_PAGE_BINDING_ROWS,
    MAX_PROJECT_PAGE_BINDING_ROWS,
  );
  const state = body.params?.state;
  const filter = state === undefined ? {} : { state };
  switch (body.operation) {
    case "inbox.list":
      return { limit, ...filter };
    case "pr.status":
      return { sessionId };
    case "session.list":
      return {
        limit,
        projectId,
        ...(state === undefined ? {} : { states: [state] }),
      };
    case "board.task.list":
      return { inProjectId: projectId, limit, ...filter };
    case "goal.list":
    case "goal.show":
    case "routine.list":
      return { limit, projectId, ...filter };
  }
};

/**
 * The request a binding makes, or the code that refuses it: a block that
 * names another Project, a `pr.status` without a reading Session (a person
 * has no Project-wide pull request read), or a filter the read refuses.
 * `goal.show` reads as `goal.list` for the Page's Project.
 */
export const boundRequestOf = (
  body: LiveBody,
  projectId: string,
  sessionId?: string,
): BoundReadRequest | { readonly refused: string } => {
  if (
    body.params?.projectId !== undefined &&
    body.params.projectId !== projectId
  )
    return { refused: "frame_invalid" };
  if (body.operation === "pr.status" && sessionId === undefined)
    return { refused: "command_not_implemented" };
  const method = body.operation === "goal.show" ? "goal.list" : body.operation;
  const parsed = localNodeRequestPayloadSchema.safeParse({
    method,
    parameters: parametersOf(body, projectId, sessionId),
  });
  return parsed.success && isBoundRequest(parsed.data)
    ? parsed.data
    : { refused: "frame_invalid" };
};

const isBoundRequest = (
  request: LocalNodeRequestPayload,
): request is BoundReadRequest => BOUND_SET.has(request.method);

const isBoundResult = (
  result: LocalNodeSuccessResult,
  method: BoundReadRequest["method"],
): result is BoundResult & LocalNodeSuccessResult => result.method === method;

/**
 * One block's read as the reader: its result, the Node error code that
 * refused it, `deadline_exceeded` past `LIVE_READ_TIMEOUT`, or
 * `internal_error` for a defect, so one read never breaks the show. An
 * interruption of the show still interrupts it.
 */
const evaluate = <TRequirements>(
  reader: PageReader<TRequirements>,
  body: LiveBody,
  projectId: string,
): Effect.Effect<ProjectPageLive, never, TRequirements> => {
  const request = boundRequestOf(body, projectId, reader.sessionId);
  if ("refused" in request) return Effect.succeed(request);
  return reader.read(request).pipe(
    Effect.map((result): ProjectPageLive =>
      isBoundResult(result, request.method)
        ? { result }
        : { refused: "internal_error" },
    ),
    Effect.catch((error) => Effect.succeed({ refused: error.code })),
    Effect.timeoutOption(LIVE_READ_TIMEOUT),
    Effect.map(
      Option.getOrElse((): ProjectPageLive => ({
        refused: "deadline_exceeded",
      })),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.succeed<ProjectPageLive>({ refused: "internal_error" }),
    ),
  );
};

/** Keeps each result while the show stays within its byte budget; a later block reads `frame_too_large`. */
const withinBudget = (
  evaluated: readonly (readonly [string, ProjectPageLive])[],
): Readonly<Record<string, ProjectPageLive>> =>
  evaluated.reduce<{
    readonly bytes: number;
    readonly live: Readonly<Record<string, ProjectPageLive>>;
  }>(
    (kept, [id, live]) => {
      const bytes = kept.bytes + Buffer.byteLength(JSON.stringify(live));
      return bytes > MAX_PROJECT_PAGE_LIVE_BYTES
        ? {
            ...kept,
            live: { ...kept.live, [id]: { refused: "frame_too_large" } },
          }
        : { bytes, live: { ...kept.live, [id]: live } };
    },
    { bytes: 0, live: {} },
  ).live;

/**
 * Evaluates each `live` block of a shown Page as its reader, with the Page's
 * Project. A read the reader may not call, or one that fails, reads as
 * `refused` with the Node's error code; the show itself still succeeds, and
 * the Page never widens what its reader may see.
 */
export const evaluateLiveBlocks = <TRequirements>(
  reader: PageReader<TRequirements>,
  shown: ProjectPageShowResult,
): Effect.Effect<ProjectPageShowResult, never, TRequirements> =>
  Effect.forEach(
    shown.page.blocks.flatMap((block) =>
      block.type === "live" ? [block] : [],
    ),
    (block) =>
      evaluate(reader, block.body, shown.page.projectId).pipe(
        Effect.map((live) => [block.id, live] as const),
      ),
    { concurrency: 4 },
  ).pipe(
    Effect.map((evaluated) => ({ ...shown, live: withinBudget(evaluated) })),
  );

/** A Page request's result with its `live` blocks evaluated as the reader when it shows a Page. */
export const withLiveBlocks =
  <TRequirements>(reader: PageReader<TRequirements>) =>
  (
    result: ProjectPageResult,
  ): Effect.Effect<ProjectPageResult, never, TRequirements> =>
    result.method === "project.page.show"
      ? evaluateLiveBlocks(reader, result)
      : Effect.succeed(result);
