import {
  type LocalNodeClient,
  MaiaClientError,
  type Workspace,
  type WorkspaceContext,
  type WorkspaceContextShowResult,
  workspaceContextShowResultSchema,
  type WorkspaceSelectParameters,
  workspaceSelectParametersSchema,
  type WorkspaceSelectResult,
  workspaceSelectResultSchema,
  type WorkspaceSystemPromptInput,
} from "@maiaos/sdk";
import { Data, Effect, Semaphore, SynchronizedRef } from "effect";

import { nextCompactId } from "../id-generator/index.js";

export type {
  Workspace,
  WorkspaceContext,
  WorkspaceSelectParameters,
  WorkspaceSystemPromptInput,
} from "@maiaos/sdk";

export const WORKSPACE_SCOPE_SCHEMA_VERSION = 1;
export const MAX_WORKSPACE_SCOPE_KEY_BYTES = 512;

/**
 * `empty`: the Node answered that it has no active Workspace context yet, as
 * on a fresh Node; that is a state to start from, not a failure.
 */
export type WorkspaceScopeErrorReason =
  | "bounds_exceeded"
  | "cancelled"
  | "empty"
  | "offline"
  | "outcome_unknown"
  | "protocol_rejected"
  | "stale"
  | "timed_out"
  | "unavailable";

export type WorkspaceScopeOperation =
  "workspace.context.show" | "workspace.scope.active" | "workspace.select";

export class WorkspaceScopeError extends Data.TaggedError(
  "WorkspaceScopeError",
)<{
  readonly message: string;
  readonly operation: WorkspaceScopeOperation;
  readonly reason: WorkspaceScopeErrorReason;
}> {}

export type WorkspaceScopeAuthority =
  | {
      readonly delivery: WorkspaceSelectResult["delivery"];
      readonly method: "workspace.select";
      readonly receipt: WorkspaceSelectResult["receipt"];
    }
  | { readonly method: "workspace.context.show" };

export type WorkspaceScope = {
  readonly authority: WorkspaceScopeAuthority;
  readonly context: WorkspaceContext;
  readonly key: string;
  readonly schemaVersion: typeof WORKSPACE_SCOPE_SCHEMA_VERSION;
  readonly workspace: Workspace;
};

export type WorkspaceScopeService = {
  /** Returns the immutable local projection, never a caller-selected scope. */
  readonly active: () => Effect.Effect<WorkspaceScope, WorkspaceScopeError>;
  /** Loads the server-owned active context. The request accepts no identity. */
  readonly refresh: () => Effect.Effect<WorkspaceScope, WorkspaceScopeError>;
  /** Selects through the authoritative operation and applies its receipt-bound result. */
  readonly select: (
    parameters: WorkspaceSelectParameters,
  ) => Effect.Effect<WorkspaceScope, WorkspaceScopeError>;
};

const workspaceScopePolicy = {
  deadlineMs: 5500,
} as const;

const textEncoder = new TextEncoder();

const frozenSystemPromptInput = (
  input: WorkspaceSystemPromptInput,
): WorkspaceSystemPromptInput =>
  Object.freeze({
    contextRevision: input.contextRevision,
    focus: Object.freeze({
      projectId: input.focus.projectId,
      repositoryId: input.focus.repositoryId,
    }),
    members: Object.freeze(
      input.members.map((member) =>
        Object.freeze({
          projectId: member.projectId,
          projectRevision: member.projectRevision,
          repositoryId: member.repositoryId,
          repositoryRevision: member.repositoryRevision,
        }),
      ),
    ),
    schemaVersion: input.schemaVersion,
    workspaceId: input.workspaceId,
    workspaceRevision: input.workspaceRevision,
  });

const frozenContext = (context: WorkspaceContext): WorkspaceContext =>
  Object.freeze({
    contextRevision: context.contextRevision,
    schemaVersion: context.schemaVersion,
    systemPromptInput: frozenSystemPromptInput(context.systemPromptInput),
    updatedAt: context.updatedAt,
    workspaceId: context.workspaceId,
    workspaceRevision: context.workspaceRevision,
  });

const frozenWorkspace = (workspace: Workspace): Workspace =>
  Object.freeze({ ...workspace });

const frozenAuthority = (
  authority: WorkspaceScopeAuthority,
): WorkspaceScopeAuthority =>
  authority.method === "workspace.context.show"
    ? Object.freeze({ method: authority.method })
    : Object.freeze({
        delivery: authority.delivery,
        method: authority.method,
        receipt: Object.freeze({
          ...authority.receipt,
          target: Object.freeze({ ...authority.receipt.target }),
        }),
      });

const boundsError = (): WorkspaceScopeError =>
  new WorkspaceScopeError({
    message: "The authoritative Workspace voice scope exceeds its byte bound.",
    operation: "workspace.context.show",
    reason: "bounds_exceeded",
  });

const deriveScopeKey = (context: WorkspaceContext): string =>
  [
    "maia.workspace.scope",
    String(WORKSPACE_SCOPE_SCHEMA_VERSION),
    context.workspaceId,
    context.workspaceRevision,
    context.contextRevision,
    context.systemPromptInput.focus.projectId,
    context.systemPromptInput.focus.repositoryId,
  ].join("/");

const makeWorkspaceScope = (input: {
  readonly authority: WorkspaceScopeAuthority;
  readonly context: WorkspaceContext;
  readonly workspace: Workspace;
}): Effect.Effect<WorkspaceScope, WorkspaceScopeError> =>
  Effect.try({
    catch: () => boundsError(),
    try: () => {
      const context = frozenContext(input.context);
      const key = deriveScopeKey(context);
      if (textEncoder.encode(key).byteLength > MAX_WORKSPACE_SCOPE_KEY_BYTES)
        throw boundsError();
      return Object.freeze({
        authority: frozenAuthority(input.authority),
        context,
        key,
        schemaVersion: WORKSPACE_SCOPE_SCHEMA_VERSION,
        workspace: frozenWorkspace(input.workspace),
      });
    },
  });

/** A fresh Node answers that no active Workspace context exists yet. */
const noActiveContext = (
  error: MaiaClientError,
  operation: WorkspaceScopeOperation,
): boolean =>
  operation === "workspace.context.show" &&
  error.remoteError?.code === "resource_not_found";

const errorReason = (
  error: unknown,
  operation: WorkspaceScopeOperation,
): WorkspaceScopeErrorReason => {
  if (error instanceof WorkspaceScopeError) return error.reason;
  if (error instanceof MaiaClientError) {
    const nestedReason =
      error.cause !== null && typeof error.cause === "object"
        ? Reflect.get(error.cause, "reason")
        : undefined;
    if (nestedReason === "outcome_unknown") return "outcome_unknown";
    if (nestedReason === "cancelled_before_dispatch") return "cancelled";
    if (nestedReason === "deadline_before_dispatch") return "timed_out";
    if (nestedReason === "bounds_exceeded" || nestedReason === "saturated")
      return "bounds_exceeded";
    if (nestedReason === "storage_conflict") return "stale";
    if (
      nestedReason === "response_invalid" ||
      error.code === "invalid_request" ||
      error.code === "invalid_response"
    )
      return "protocol_rejected";
    if (error.code === "cancelled") return "cancelled";
    if (noActiveContext(error, operation)) return "empty";
  }
  return operation === "workspace.select" ? "outcome_unknown" : "offline";
};

const workspaceError = (
  operation: WorkspaceScopeOperation,
  error: unknown,
): WorkspaceScopeError =>
  error instanceof WorkspaceScopeError
    ? error
    : new WorkspaceScopeError({
        message: `The ${operation} request failed.`,
        operation,
        reason: errorReason(error, operation),
      });

const sdkRequest = <TValue>(
  operation: Exclude<WorkspaceScopeOperation, "workspace.scope.active">,
  request: (signal?: AbortSignal) => Promise<TValue>,
): Effect.Effect<TValue, WorkspaceScopeError> => {
  const requested = Effect.tryPromise({
    catch: (error) => workspaceError(operation, error),
    try: request,
  });
  if (operation === "workspace.select") return requested;
  return requested.pipe(
    Effect.timeoutOrElse({
      duration: workspaceScopePolicy.deadlineMs,
      orElse: () =>
        Effect.fail(
          new WorkspaceScopeError({
            message: "The active Workspace context request timed out.",
            operation,
            reason: "timed_out",
          }),
        ),
    }),
  );
};

type WorkspaceScopeState = {
  readonly active?: WorkspaceScope;
};

type ScopeRequestOptions = {
  readonly messageId: string;
  readonly signal?: AbortSignal;
};

type ScopeReplacement = {
  readonly clearBeforeLoad?: boolean;
  readonly load: (options: ScopeRequestOptions) => Promise<unknown>;
  readonly operation: Exclude<
    WorkspaceScopeOperation,
    "workspace.scope.active"
  >;
  readonly state: SynchronizedRef.SynchronizedRef<WorkspaceScopeState>;
  readonly validate: (
    value: unknown,
  ) => Effect.Effect<WorkspaceScope, WorkspaceScopeError>;
};

const loadScope = (
  replacement: ScopeReplacement,
  signal: AbortSignal | undefined,
): Effect.Effect<unknown, WorkspaceScopeError> =>
  Effect.flatMap(
    nextCompactId(
      `workspace_scope_${replacement.operation.replaceAll(".", "_")}`,
    ),
    (messageId) =>
      sdkRequest(replacement.operation, () =>
        replacement.load({ messageId, signal }),
      ),
  );

const replaceScope = (
  replacement: ScopeReplacement,
): Effect.Effect<WorkspaceScope, WorkspaceScopeError> =>
  Effect.acquireUseRelease(
    Effect.sync(() =>
      replacement.operation === "workspace.select"
        ? undefined
        : new AbortController(),
    ),
    (controller) =>
      Effect.suspend(() =>
        replacement.clearBeforeLoad === true
          ? SynchronizedRef.set(replacement.state, {})
          : Effect.void,
      ).pipe(
        Effect.andThen(loadScope(replacement, controller?.signal)),
        Effect.flatMap(replacement.validate),
        Effect.tap((scope) =>
          SynchronizedRef.set(replacement.state, { active: scope }),
        ),
      ),
    (controller) =>
      Effect.sync(() => {
        controller?.abort();
      }),
  );

const parseShowScope = (
  value: unknown,
): Effect.Effect<WorkspaceScope, WorkspaceScopeError> =>
  Effect.try({
    catch: (error) => workspaceError("workspace.context.show", error),
    try: () => workspaceContextShowResultSchema.parse(value),
  }).pipe(
    Effect.flatMap((result: WorkspaceContextShowResult) =>
      makeWorkspaceScope({
        authority: { method: "workspace.context.show" },
        context: result.context,
        workspace: result.workspace,
      }),
    ),
  );

const selectionMatches = (
  result: WorkspaceSelectResult,
  parameters: WorkspaceSelectParameters,
): boolean =>
  result.receipt.commandId === parameters.commandId &&
  result.workspace.id === parameters.workspaceId &&
  result.context.systemPromptInput.focus.projectId === parameters.projectId &&
  result.context.systemPromptInput.focus.repositoryId ===
    parameters.repositoryId;

const parseSelectedScope = (
  value: unknown,
  parameters: WorkspaceSelectParameters,
): Effect.Effect<WorkspaceScope, WorkspaceScopeError> =>
  Effect.try({
    catch: (error) => workspaceError("workspace.select", error),
    try: () => {
      const result = workspaceSelectResultSchema.parse(value);
      if (!selectionMatches(result, parameters))
        throw new WorkspaceScopeError({
          message:
            "The Workspace selection result does not match the requested target.",
          operation: "workspace.select",
          reason: "protocol_rejected",
        });
      return result;
    },
  }).pipe(
    Effect.flatMap((result) =>
      makeWorkspaceScope({
        authority: {
          delivery: result.delivery,
          method: "workspace.select",
          receipt: result.receipt,
        },
        context: result.context,
        workspace: result.workspace,
      }),
    ),
  );

const activeScope = (
  state: SynchronizedRef.SynchronizedRef<WorkspaceScopeState>,
): Effect.Effect<WorkspaceScope, WorkspaceScopeError> =>
  SynchronizedRef.get(state).pipe(
    Effect.flatMap(({ active }) =>
      active === undefined
        ? Effect.fail(
            new WorkspaceScopeError({
              message: "No authoritative Workspace scope is active.",
              operation: "workspace.scope.active",
              reason: "unavailable",
            }),
          )
        : Effect.succeed(active),
    ),
  );

const refreshScope = (
  client: LocalNodeClient,
  state: SynchronizedRef.SynchronizedRef<WorkspaceScopeState>,
) =>
  replaceScope({
    load: (options) => client.showWorkspaceContext({}, options),
    operation: "workspace.context.show",
    state,
    validate: parseShowScope,
  });

const requireCurrentSelection = (
  scope: WorkspaceScope,
  parameters: WorkspaceSelectParameters,
): Effect.Effect<WorkspaceSelectParameters, WorkspaceScopeError> =>
  parameters.expectedActiveWorkspaceId === scope.workspace.id &&
  parameters.expectedActiveContextRevision === scope.context.contextRevision
    ? Effect.succeed(parameters)
    : Effect.fail(
        new WorkspaceScopeError({
          message:
            "The Workspace selection is not based on the current authoritative scope.",
          operation: "workspace.select",
          reason: "stale",
        }),
      );

const selectScope = (
  client: LocalNodeClient,
  state: SynchronizedRef.SynchronizedRef<WorkspaceScopeState>,
  parameters: WorkspaceSelectParameters,
) =>
  Effect.try({
    catch: (error) => workspaceError("workspace.select", error),
    try: () => workspaceSelectParametersSchema.parse(parameters),
  }).pipe(
    Effect.bindTo("parameters"),
    Effect.bind("scope", () => activeScope(state)),
    Effect.flatMap(({ parameters: validated, scope }) =>
      requireCurrentSelection(scope, validated),
    ),
    Effect.flatMap((validatedParameters) =>
      replaceScope({
        clearBeforeLoad: true,
        load: (options) => client.selectWorkspace(validatedParameters, options),
        operation: "workspace.select",
        state,
        validate: (value) => parseSelectedScope(value, validatedParameters),
      }),
    ),
  );

export const makeWorkspaceScopeService = (
  client: LocalNodeClient,
): WorkspaceScopeService => {
  const state = SynchronizedRef.makeUnsafe<WorkspaceScopeState>({});
  const requests = Semaphore.makeUnsafe(1);
  return {
    active: () => activeScope(state),
    refresh: () => requests.withPermit(refreshScope(client, state)),
    select: (parameters) =>
      requests.withPermit(
        Effect.uninterruptible(selectScope(client, state, parameters)),
      ),
  };
};

export const unavailableWorkspaceScopeService: WorkspaceScopeService = {
  active: () =>
    Effect.fail(
      new WorkspaceScopeError({
        message: "Workspace scope is unavailable on this platform.",
        operation: "workspace.scope.active",
        reason: "unavailable",
      }),
    ),
  refresh: () =>
    Effect.fail(
      new WorkspaceScopeError({
        message: "Workspace context is unavailable on this platform.",
        operation: "workspace.context.show",
        reason: "unavailable",
      }),
    ),
  select: () =>
    Effect.fail(
      new WorkspaceScopeError({
        message: "Workspace selection is unavailable on this platform.",
        operation: "workspace.select",
        reason: "unavailable",
      }),
    ),
};
