import { type LocalNodeRequestOptions, MaiaClientError } from "@maiaos/sdk";
import { Clock, Effect, Schema } from "effect";

import { type Fault, type HostRequest, readOnce } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";

/**
 * PENDING(BRD-1h): the board's read of the tasks a Session holds, mocked until
 * the board lane publishes it. The lead decided the contract:
 * `board.tasks.list` with `{ projectId, held: true }` answers
 * `{ method: "board.tasks.list", items: HeldTask[] }`, each item a task whose
 * `holderSessionId` names the Session that holds it. `request` from
 * `useHost()` sends the method, and the Effect Schemas below decode the
 * fields the screen shows.
 *
 * This file alone changes when the board lane publishes the real shape (a
 * Session field or a board read): the method, the schema and the grouping
 * here, with no edit to the list, the detail or their views.
 */
const METHOD = "board.tasks.list";

/**
 * The protocol's board task states (`boardTaskStateEffectSchema` in
 * `packages/protocol/src/board/effect-schema.ts`). The web bundle does not
 * import the protocol package, so the literals sit here.
 */
const TASK_STATES = [
  "waiting",
  "ready",
  "claimed",
  "blocked",
  "completed",
  "failed",
  "cancelled",
] as const;

const ISO_TIME =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

const isoTime = Schema.String.check(
  Schema.isPattern(ISO_TIME),
  Schema.makeFilter((value) => !Number.isNaN(Date.parse(value)), {
    expected: "a valid ISO time",
  }),
);

const heldTaskSchema = Schema.Struct({
  claim: Schema.Struct({ leaseExpiresAt: isoTime }),
  holderSessionId: Schema.String,
  id: Schema.String,
  state: Schema.Literals(TASK_STATES),
  title: Schema.String,
});

/** A board task a Session holds: its id, title and state, the Session that claimed it and when that claim's lease ends. */
export type HeldTask = typeof heldTaskSchema.Type;

const heldTasksResultSchema = Schema.Struct({
  items: Schema.Array(heldTaskSchema),
  method: Schema.Literal(METHOD),
});

/** The held tasks of one Project as of one read: by holding Session, and the host's clock when the Node answered. */
export type HeldTaskBoard = {
  /** The host's time of the read, in milliseconds since the epoch: a lease that ends at or before it has expired. */
  readonly asOf: number;
  readonly byHolder: ReadonlyMap<string, readonly HeldTask[]>;
};

/** The held tasks of a Project as a screen shows them: the latest read, or why there is none. */
export type HeldTasks = Exclude<
  Loaded<HeldTaskBoard>,
  { readonly status: "loading" }
>;

/** The tasks one Session holds, 0..N, or why the read gave none. */
export type SessionTasks =
  | {
      readonly asOf: number;
      readonly items: readonly HeldTask[];
      readonly status: "ready";
    }
  | { readonly status: Fault };

const boardOf = (items: readonly HeldTask[], asOf: number): HeldTasks => ({
  status: "ready",
  value: {
    asOf,
    byHolder: Map.groupBy(items, ({ holderSessionId }) => holderSessionId),
  },
});

const MISSING = `${METHOD} is not on this Node.`;

/**
 * A Node without `board.tasks.list` may refuse it as `frame_invalid`, because
 * the request fails the Node's protocol schema, instead of `unsupported_method`
 * (the refusal that precedent gave `goal.show` before the SDK had it). This
 * remaps that one refusal, so the screen words it as "Not on this Node yet".
 * The cost: a real schema bug in this request reads the same way. Delete it
 * with the rest of this file's PENDING code when the board lane publishes the
 * read.
 */
const asMissingMethod = (error: unknown): never => {
  if (
    error instanceof MaiaClientError &&
    error.remoteError?.code === "frame_invalid"
  )
    throw new MaiaClientError("remote_error", MISSING, {
      cause: error,
      remoteError: {
        code: "unsupported_method",
        message: MISSING,
        retryable: false,
      },
      synthetic: true,
    });
  throw error;
};

const askBoard = (
  request: HostRequest,
  projectId: string,
  options: LocalNodeRequestOptions,
) =>
  request(
    {
      method: METHOD,
      parameters: { held: true, projectId },
      result: heldTasksResultSchema,
    },
    options,
  ).catch(asMissingMethod);

/**
 * One read of the tasks the Project's Sessions hold. It never fails: a Node
 * that lacks the method, refuses it or does not answer gives the fault, so a
 * task read cannot blank what its caller shows.
 */
export const readHeldTasks = (
  request: HostRequest,
  projectId: string,
): Effect.Effect<HeldTasks> =>
  readOnce((options) => askBoard(request, projectId, options)).pipe(
    Effect.matchEffect({
      onFailure: (status): Effect.Effect<HeldTasks> =>
        Effect.succeed({ status }),
      onSuccess: ({ items }) =>
        Clock.currentTimeMillis.pipe(
          Effect.map((asOf) => boardOf(items, asOf)),
        ),
    }),
  );

/** The tasks a Session holds in a read: none for a Session no task names, or the fault of the read. */
export const heldBy = (tasks: HeldTasks, sessionId: string): SessionTasks =>
  tasks.status === "ready"
    ? {
        asOf: tasks.value.asOf,
        items: tasks.value.byHolder.get(sessionId) ?? [],
        status: "ready",
      }
    : { status: tasks.status };

/** Whether the task's claim lease ended at or before `asOf`, by the host's clock. */
export const leaseExpired = (task: HeldTask, asOf: number): boolean =>
  Date.parse(task.claim.leaseExpiresAt) <= asOf;
