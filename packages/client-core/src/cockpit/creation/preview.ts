import {
  type Connection,
  connectionModelIdSchema,
  type NewIdentifier,
  planSessionCreation,
  sessionBaseRefSchema,
  type SessionCreationInput,
  type SessionCreationTemplate,
} from "@maiaos/sdk";
import { Clock, Duration, Effect, Option, Random } from "effect";

import { nextCompactId } from "../../id-generator/index.js";
import {
  type CockpitClient,
  CockpitError,
  toCockpitError,
} from "../client/index.js";

import { signed } from "./digest.js";
import {
  acceptsModel,
  connectionsFor,
  listCreationConnections,
  listExecutionWorkspaces,
} from "./executors.js";
import type {
  ConnectionSummary,
  CreationDraft,
  CreationPreview,
} from "./model.js";

/** One batch never exceeds what `session.observe` can follow by ID. */

/** The largest task one Session takes, in UTF-8 bytes. */

const PREVIEW_LIFETIME = Duration.minutes(5);

export const invalid = (message: string) =>
  new CockpitError({ message, operation: "session.create", reason: "invalid" });

/**
 * The SDK's batch mints command and request IDs through a synchronous
 * `newId`. This one draws from Effect's `Random`, like the package
 * `IdGenerator`, so a seeded `Random` keeps tests deterministic. The IDs
 * deduplicate commands and grant no authority.
 */
export const randomNewId: Effect.Effect<NewIdentifier> = Effect.map(
  Effect.service(Random.Random),
  (random) => (prefix) =>
    `${prefix}_${Array.from({ length: 32 }, () =>
      Math.floor(random.nextDoubleUnsafe() * 16).toString(16),
    ).join("")}`,
);

const capacityWarnings = (
  connection: ConnectionSummary | undefined,
  count: number,
  now: number,
): readonly string[] => {
  if (connection === undefined) return [];
  return [
    ...(connection.state === "enabled"
      ? []
      : [
          `${connection.name} is ${connection.state}; the Node will refuse every item.`,
        ]),
    ...(connection.limitedUntil !== null &&
    Date.parse(connection.limitedUntil) > now
      ? [`${connection.name} is limited until ${connection.limitedUntil}.`]
      : []),
    ...(count > connection.maxConcurrentSessions
      ? [
          `${connection.name} runs at most ${String(connection.maxConcurrentSessions)} Sessions at once; the Node refuses items beyond its free slots.`,
        ]
      : []),
  ];
};

const chooseConnection = (
  connections: readonly Connection[],
  draft: CreationDraft,
): Effect.Effect<Option.Option<ConnectionSummary>, CockpitError> => {
  if (draft.connectionId === undefined) return Effect.succeed(Option.none());
  const found = connections.find(
    (connection) => connection.connectionId === draft.connectionId,
  );
  return found === undefined
    ? Effect.fail(
        invalid("That account is not a Connection for this executor."),
      )
    : Effect.succeed(
        Option.some({
          connectionId: found.connectionId,
          executor: found.executor,
          limitedUntil: found.limitedUntil,
          maxConcurrentSessions: found.maxConcurrentSessions,
          name: found.name,
          state: found.state,
        }),
      );
};

/**
 * The model and base ref, checked against the protocol before a preview:
 * a model needs a gateway Connection, and a base ref is a safe Git name.
 */
const chooseOptions = (
  draft: CreationDraft,
  connection?: ConnectionSummary,
): Effect.Effect<
  { readonly baseRef?: string; readonly model?: string },
  CockpitError
> => {
  const model = draft.model?.trim() ?? "";
  const baseRef = draft.baseRef?.trim() ?? "";
  if (
    model !== "" &&
    !acceptsModel(
      connection === undefined ? [] : [connection],
      draft.connectionId,
    )
  )
    return Effect.fail(invalid("Only a gateway Connection takes a model."));
  if (model !== "" && !connectionModelIdSchema.safeParse(model).success)
    return Effect.fail(invalid("That is not a model ID the gateway accepts."));
  if (baseRef !== "" && !sessionBaseRefSchema.safeParse(baseRef).success)
    return Effect.fail(invalid("That is not a branch, tag or commit name."));
  return Effect.succeed({
    ...(baseRef === "" ? {} : { baseRef }),
    ...(model === "" ? {} : { model }),
  });
};

/**
 * The execution Workspace the batch runs in. A named Workspace must be a
 * ready Workspace of this Project; without a name, the main checkout.
 */
const chooseWorkspace = (client: CockpitClient, draft: CreationDraft) =>
  Effect.flatMap(listExecutionWorkspaces(client, draft.projectId), (ready) => {
    const chosen =
      draft.workspaceId === undefined
        ? ready[0]
        : ready.find((workspace) => workspace.id === draft.workspaceId);
    return chosen === undefined
      ? Effect.fail(
          invalid(
            `This Project has no ready execution Workspace${draft.workspaceId === undefined ? "" : " by that ID"}.`,
          ),
        )
      : Effect.succeed(chosen);
  });

/** The named account or gateway, with the model and base ref it allows. */
const chooseAccount = (client: CockpitClient, draft: CreationDraft) =>
  Effect.gen(function* () {
    const connections = connectionsFor(
      yield* listCreationConnections(client),
      draft.executor,
    );
    const connection = Option.getOrUndefined(
      yield* chooseConnection(connections, draft),
    );
    const options = yield* chooseOptions(draft, connection);
    const choice = {
      ...options,
      ...(connection === undefined ? {} : { connection }),
      executor: draft.executor,
    };
    return { choice, connection };
  });

/** What `session.create` takes for every Session of a confirmed preview. */
export const sessionTemplate = (
  preview: Pick<
    CreationPreview,
    "baseRef" | "connection" | "executor" | "model"
  >,
): SessionCreationTemplate => ({
  ...(preview.connection === undefined ||
  preview.connection.executor === "gateway"
    ? { executor: preview.executor }
    : {}),
  ...(preview.connection === undefined
    ? {}
    : { connectionId: preview.connection.connectionId }),
  ...(preview.model === undefined ? {} : { model: preview.model }),
  ...(preview.baseRef === undefined
    ? {}
    : { worktree: { baseRef: preview.baseRef } }),
});

/** The SDK's plan of the batch: its bounded tasks and their command IDs. */
const planTasks = (client: CockpitClient, input: SessionCreationInput) =>
  Effect.flatMap(randomNewId, (newId) =>
    Effect.tryPromise({
      catch: (error) => toCockpitError("session.create", error),
      try: (signal) => planSessionCreation(client, input, { newId, signal }),
    }),
  );

/**
 * Builds the exact, bounded batch to confirm. The SDK splits the tasks and
 * mints every command ID once, so a retry after an unknown outcome reuses
 * them. Nothing reaches the Node except the `connection.list` and
 * `workspace.list` reads.
 */
export const previewCreation = (
  client: CockpitClient,
  draft: CreationDraft,
): Effect.Effect<CreationPreview, CockpitError> =>
  Effect.gen(function* () {
    const workspace = yield* chooseWorkspace(client, draft);
    const { choice, connection } = yield* chooseAccount(client, draft);
    const plan = yield* planTasks(client, {
      session: sessionTemplate(choice),
      split: draft.mode === "bulk" ? "lines" : "whole",
      text: draft.text,
      workspaceId: workspace.id,
    });
    const now = yield* Clock.currentTimeMillis;
    return signed({
      ...choice,
      dispatch: "sessions",
      expiresAt: now + Duration.toMillis(PREVIEW_LIFETIME),
      items: plan.items,
      previewId: yield* nextCompactId("preview"),
      projectId: draft.projectId,
      refusals: plan.refusals,
      warnings: capacityWarnings(connection, plan.items.length, now),
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    });
  });
