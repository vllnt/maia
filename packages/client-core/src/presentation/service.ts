import {
  type LocalNodeClient,
  MaiaClientError,
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
  presentationDirectoryParametersSchema,
  type PresentationDirectoryResult,
  presentationProjectListParametersSchema,
  type PresentationProjectListResult,
  presentationSessionListParametersSchema,
  type PresentationSessionListResult,
} from "@maiaos/sdk";
import { Context, Data, Effect, Layer } from "effect";

export type DirectoryRequest = {
  readonly afterCursor?: string;
  readonly generation: number;
  readonly viewId: string;
};
export type PresentationErrorReason =
  "denied" | "invalid" | "offline" | "scope_mismatch" | "unavailable";
export class PresentationError extends Data.TaggedError("PresentationError")<{
  readonly message: string;
  readonly reason: PresentationErrorReason;
}> {
  constructor(reason: PresentationErrorReason) {
    super({ message: `Workspace directory ${reason}.`, reason });
  }
}
export type ProjectListRequest = DirectoryRequest & {
  readonly containerId: string;
};
export type SessionListRequest = DirectoryRequest & {
  readonly target: PresentationSessionListResult["target"];
};
export type PresentationService = {
  readonly directory: (
    input: DirectoryRequest,
  ) => Effect.Effect<PresentationDirectoryResult, PresentationError>;
  readonly identifier: Effect.Effect<string, PresentationError>;
  readonly projects: (
    input: ProjectListRequest,
  ) => Effect.Effect<PresentationProjectListResult, PresentationError>;
  readonly sessions: (
    input: SessionListRequest,
  ) => Effect.Effect<PresentationSessionListResult, PresentationError>;
};
export class PresentationApi extends Context.Service<
  PresentationApi,
  PresentationService
>()("@maiaos/client-core/PresentationApi") {}
const mapError = (error: unknown): PresentationError => {
  if (error instanceof PresentationError) return error;
  if (error instanceof MaiaClientError) {
    const code = error.remoteError?.code ?? error.code;
    const cause = error.cause;
    const reason =
      cause !== null && typeof cause === "object"
        ? Reflect.get(cause, "reason")
        : undefined;
    if (
      code === "authentication_failed" ||
      code === "authorization_failed" ||
      reason === "request_denied" ||
      reason === "credential_invalid"
    )
      return new PresentationError("denied");
    if (code === "storage_conflict")
      return new PresentationError("scope_mismatch");
    if (code === "command_not_implemented")
      return new PresentationError("unavailable");
    if (
      code === "invalid_request" ||
      code === "invalid_response" ||
      code === "correlation_mismatch"
    )
      return new PresentationError("invalid");
  }
  return new PresentationError("offline");
};
type Dependencies = {
  readonly client: Pick<
    LocalNodeClient,
    | "showPresentationCatalog"
    | "showProjectList"
    | "showSessionList"
    | "showWorkspaceDirectory"
  >;
  readonly identifier: PresentationService["identifier"];
};
const readDirectory = (
  { client, identifier }: Dependencies,
  parameters: unknown,
) =>
  Effect.gen(function* () {
    const admitted = yield* Effect.try({
      catch: () => new PresentationError("invalid"),
      try: () => presentationDirectoryParametersSchema.parse(parameters),
    });
    const catalogId = yield* identifier;
    yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) =>
        client.showPresentationCatalog({}, { messageId: catalogId, signal }),
    });
    const messageId = yield* identifier;
    return yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) =>
        client.showWorkspaceDirectory(admitted, { messageId, signal }),
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5500 millis",
      orElse: () => Effect.fail(new PresentationError("offline")),
    }),
  );
const directory =
  (dependencies: Dependencies): PresentationService["directory"] =>
  (input) => {
    // Snapshot before yielding; caller mutation cannot retarget this view.
    const parameters = {
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: input.generation,
      page: {
        limit: 20,
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
      },
      viewId: input.viewId,
    };
    return readDirectory(dependencies, parameters);
  };
const readProjects = (
  { client, identifier }: Dependencies,
  parameters: unknown,
) =>
  Effect.gen(function* () {
    const admitted = yield* Effect.try({
      catch: () => new PresentationError("invalid"),
      try: () => presentationProjectListParametersSchema.parse(parameters),
    });
    const catalogId = yield* identifier;
    yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) =>
        client.showPresentationCatalog({}, { messageId: catalogId, signal }),
    });
    const messageId = yield* identifier;
    return yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) => client.showProjectList(admitted, { messageId, signal }),
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5500 millis",
      orElse: () => Effect.fail(new PresentationError("offline")),
    }),
  );
const projects =
  (dependencies: Dependencies): PresentationService["projects"] =>
  (input) => {
    const parameters = {
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: input.generation,
      page: {
        containerId: input.containerId,
        limit: 20,
        ...(input.afterCursor === undefined
          ? {}
          : { afterCursor: input.afterCursor }),
      },
      viewId: input.viewId,
    };
    return readProjects(dependencies, parameters);
  };
const readSessions = (
  { client, identifier }: Dependencies,
  parameters: unknown,
) =>
  Effect.gen(function* () {
    const admitted = yield* Effect.try({
      catch: () => new PresentationError("invalid"),
      try: () => presentationSessionListParametersSchema.parse(parameters),
    });
    const catalogId = yield* identifier;
    yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) =>
        client.showPresentationCatalog({}, { messageId: catalogId, signal }),
    });
    const messageId = yield* identifier;
    return yield* Effect.tryPromise({
      catch: mapError,
      try: (signal) => client.showSessionList(admitted, { messageId, signal }),
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: "5500 millis",
      orElse: () => Effect.fail(new PresentationError("offline")),
    }),
  );
const sessions =
  (dependencies: Dependencies): PresentationService["sessions"] =>
  (input) => {
    const parameters = {
      catalogDigest: PRESENTATION_CATALOG_DIGEST,
      catalogVersion: PRESENTATION_CATALOG_VERSION,
      generation: input.generation,
      page: {
        afterCursor: input.afterCursor ?? "0",
        limit: 20,
        projectId: input.target.projectId,
      },
      target: { ...input.target },
      viewId: input.viewId,
    };
    return readSessions(dependencies, parameters);
  };
export const makePresentationLayer = (dependencies: Dependencies) =>
  Layer.succeed(PresentationApi, {
    directory: directory(dependencies),
    identifier: dependencies.identifier,
    projects: projects(dependencies),
    sessions: sessions(dependencies),
  });
export const unavailablePresentationLayer = Layer.succeed(PresentationApi, {
  directory: () => Effect.fail(new PresentationError("unavailable")),
  identifier: Effect.fail(new PresentationError("unavailable")),
  projects: () => Effect.fail(new PresentationError("unavailable")),
  sessions: () => Effect.fail(new PresentationError("unavailable")),
});
