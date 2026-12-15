import type { DatabaseSync } from "node:sqlite";

import type {
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
  ProjectPageActor,
  SessionRole,
} from "@maiaos/protocol";

import type { StoreConnection } from "../../storage/transaction/index.js";

/**
 * The Node's connection, as the journal, events and Sessions take it. A Page
 * statement or transaction runs on its store connection instead
 * (`storeConnection`).
 */
export type NodeConnection = DatabaseSync;

/** The store port's statements: each reads integers back as `bigint`. */
export type PageRows = Pick<StoreConnection, "prepare">;

const PROJECT_PAGE_METHODS = [
  "project.page.archive",
  "project.page.create",
  "project.page.history",
  "project.page.list",
  "project.page.move",
  "project.page.patch",
  "project.page.restore",
  "project.page.show",
] as const;

export type ProjectPageRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: (typeof PROJECT_PAGE_METHODS)[number] }
>;
export type ProjectPageResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: (typeof PROJECT_PAGE_METHODS)[number] }
>;
export type ProjectPageRequestOf<TMethod extends ProjectPageRequest["method"]> =
  Extract<ProjectPageRequest, { readonly method: TMethod }>["parameters"];

/**
 * Who asks: the receipt's actor, the attribution every revision records and,
 * for a Session, the one Project it may reach. The Node sets each field from
 * the credential, never from the request.
 */
export type ProjectPageCaller = {
  readonly actor: ProjectPageActor;
  readonly actorId: string;
  readonly projectId?: string;
  /** A Session's role, id and Agent, which the keeper and editor checks read; absent for a person. */
  readonly session?: ProjectPageSession;
};

/** A Session caller: its role, its id and the Agent the Node recorded it starting from. */
export type ProjectPageSession = {
  readonly agentId?: string;
  readonly role: SessionRole;
  readonly sessionId: string;
};

export type ProjectPageStoreContext = {
  readonly caller: ProjectPageCaller;
  readonly database: NodeConnection;
  /** The id a `project.page.create` gives its Page, minted before the writer lock. */
  readonly newPageId?: string;
  readonly now: string;
  /** The Page rows' store port, on the same connection. */
  readonly store: StoreConnection;
};

const METHOD_SET: ReadonlySet<string> = new Set(PROJECT_PAGE_METHODS);

export const isProjectPageRequest = (
  request: LocalNodeRequestPayload,
): request is ProjectPageRequest => METHOD_SET.has(request.method);

/** The reads: the store answers them; every write runs through the kernel. */
export type ProjectPageReadRequest = Extract<
  ProjectPageRequest,
  {
    readonly method:
      "project.page.history" | "project.page.list" | "project.page.show";
  }
>;

/** The reads; every other method writes a revision or the order. */
export const isProjectPageRead = (
  request: ProjectPageRequest,
): request is ProjectPageReadRequest =>
  request.method === "project.page.history" ||
  request.method === "project.page.list" ||
  request.method === "project.page.show";

/**
 * The serialized Page a write may leave, under the 1 MiB frame that carries
 * it back: 32 full markdown blocks fit with room for the envelope.
 */
export const MAX_PROJECT_PAGE_STATE_BYTES = 768 * 1024;
/** Revisions a conflict searches back for the block at its expected revision. */
export const CONFLICT_HISTORY_DEPTH = 64;
