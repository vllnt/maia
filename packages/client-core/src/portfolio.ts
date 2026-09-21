import { type LocalNodeClient, MaiaClientError } from "@maiaos/sdk";
import { Effect } from "effect";

export type PortfolioClient = Pick<
  LocalNodeClient,
  "listContainers" | "listSessions" | "showContainer" | "showSession"
>;
export type PortfolioProject = {
  readonly containerId: string;
  readonly containerRevision: string;
  readonly membershipCursor?: string;
  readonly projectId: string;
  readonly projectRevision: string;
};
export type PortfolioErrorReason =
  "denied" | "invalid_response" | "offline" | "scope_mismatch" | "unavailable";
export class PortfolioError extends Error {
  readonly _tag = "PortfolioError";
  constructor(readonly reason: PortfolioErrorReason) {
    super(`Portfolio read ${reason.replaceAll("_", " ")}.`);
  }
}
export const PORTFOLIO_PAGE_SIZE = 20;
const mapError = (error: unknown): PortfolioError => {
  if (error instanceof PortfolioError) return error;
  if (error instanceof MaiaClientError) {
    if (error.code === "invalid_response")
      return new PortfolioError("invalid_response");
    if (error.remoteError !== undefined) return new PortfolioError("denied");
    const cause = error.cause;
    const reason =
      cause !== null && typeof cause === "object"
        ? Reflect.get(cause, "reason")
        : undefined;
    if (reason === "request_denied" || reason === "credential_invalid")
      return new PortfolioError("denied");
    if (error.code === "invalid_request")
      return new PortfolioError("invalid_response");
  }
  return new PortfolioError("offline");
};
const read = <T>(request: (signal: AbortSignal) => Promise<T>) =>
  Effect.tryPromise({ catch: mapError, try: request }).pipe(
    Effect.timeoutOrElse({
      duration: "5500 millis",
      orElse: () => Effect.fail(new PortfolioError("offline")),
    }),
  );
const options = (signal: AbortSignal) => ({
  messageId: `portfolio_${globalThis.crypto.randomUUID()}`,
  signal,
});
const mismatch = () => Effect.fail(new PortfolioError("scope_mismatch"));

/** Every request is an ordinary SDK read; browsing never changes execution focus. */
const containers = (client: PortfolioClient, afterCursor?: string) =>
  read((signal) =>
    client.listContainers(
      {
        limit: PORTFOLIO_PAGE_SIZE,
        ...(afterCursor === undefined ? {} : { afterCursor }),
      },
      options(signal),
    ),
  );
const projects = (
  client: PortfolioClient,
  containerId: string,
  afterCursor?: string,
) =>
  read((signal) =>
    client.showContainer(
      {
        containerId,
        limit: PORTFOLIO_PAGE_SIZE,
        ...(afterCursor === undefined ? {} : { afterCursor }),
      },
      options(signal),
    ),
  );
const verify = (client: PortfolioClient, target: PortfolioProject) =>
  projects(client, target.containerId, target.membershipCursor).pipe(
    Effect.flatMap((page) =>
      page.container.id === target.containerId &&
      page.container.revision === target.containerRevision &&
      page.projects.some(
        (project) =>
          project.id === target.projectId &&
          project.revision === target.projectRevision,
      )
        ? Effect.void
        : mismatch(),
    ),
  );
const session = (
  client: PortfolioClient,
  target: PortfolioProject,
  sessionId: string,
) =>
  Effect.gen(function* () {
    yield* verify(client, target);
    const result = yield* read((signal) =>
      client.showSession({ sessionId }, options(signal)),
    );
    if (
      result.session.id !== sessionId ||
      result.session.projectId !== target.projectId
    )
      return yield* mismatch();
    yield* verify(client, target);
    return result;
  });
const sessions = (
  client: PortfolioClient,
  target: PortfolioProject,
  afterCursor = "0",
) =>
  Effect.gen(function* () {
    yield* verify(client, target);
    const page = yield* read((signal) =>
      client.listSessions(
        {
          afterCursor,
          limit: PORTFOLIO_PAGE_SIZE,
          projectId: target.projectId,
        },
        options(signal),
      ),
    );
    if (
      page.items.length > PORTFOLIO_PAGE_SIZE ||
      new Set(page.items.map((item) => item.id)).size !== page.items.length ||
      page.items.some((item) => item.projectId !== target.projectId)
    )
      return yield* mismatch();
    yield* verify(client, target);
    return page;
  });
export const makePortfolioService = (client: PortfolioClient) => ({
  containers: (afterCursor?: string) => containers(client, afterCursor),
  projects: (containerId: string, afterCursor?: string) =>
    projects(client, containerId, afterCursor),
  session: (target: PortfolioProject, sessionId: string) =>
    session(client, target, sessionId),
  sessions: (target: PortfolioProject, afterCursor?: string) =>
    sessions(client, target, afterCursor),
});
export type PortfolioService = ReturnType<typeof makePortfolioService>;
export const unavailablePortfolioService: PortfolioService = {
  containers: () => Effect.fail(new PortfolioError("unavailable")),
  projects: () => Effect.fail(new PortfolioError("unavailable")),
  session: () => Effect.fail(new PortfolioError("unavailable")),
  sessions: () => Effect.fail(new PortfolioError("unavailable")),
};
