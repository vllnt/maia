import { createHash } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  BROWSER_AGGREGATE_TYPE,
  browserActResultSchema,
  browserCloseResultSchema,
  browserNavigateResultSchema,
  browserOpenResultSchema,
  browserScreenshotResultSchema,
  browserSnapshotResultSchema,
  DEFAULT_BROWSER_SNAPSHOT_BYTES,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import { Effect, type Scope, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  readSessionState,
  TERMINAL_SESSION_STATES,
} from "../port-lease/records.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import { sessionProjectGuard } from "../session-guard/index.js";
import {
  appendDerivedEvent,
  commitCommandWithMutation,
  findPersistedCommand,
  getAggregateRevision,
  type PersistedCommandResult,
  wrapStoreRead,
  wrapStoreWrite,
} from "../storage/journal/index.js";
import { inImmediateTransaction } from "../storage/transaction/index.js";

import { storeBrowserArtifact } from "./artifacts.js";
import {
  type BrowserHostOptions,
  type BrowserHostService,
  makeBrowserHost,
} from "./host.js";
import { systemBrowserMemory } from "./memory.js";
import type { BrowserClosure } from "./policy.js";

export type BrowserRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `browser.${string}` }
>;
export type BrowserResult = Extract<
  LocalNodeSuccessResult,
  { readonly method: `browser.${string}` }
>;
type MutationRequest = Exclude<
  BrowserRequest,
  { readonly method: "browser.snapshot" }
>;

export const isBrowserRequest = (
  request: LocalNodeRequestPayload,
): request is BrowserRequest => request.method.startsWith("browser.");

/**
 * Who drives the browser: the operator's actor, naming any Session, or a
 * Session through its own credential (`sessionId`), which drives its own
 * browser and no other.
 */
export type BrowserActor = {
  readonly actorId: string;
  readonly sessionId?: string;
};

/** Node-owned browsers: one context per Session, each action receipted. */
export type BrowserService = {
  readonly execute: (
    actor: BrowserActor,
    request: BrowserRequest,
  ) => Effect.Effect<BrowserResult, NodeRuntimeError>;
  /** After a Session runtime's scope closed: closes its browser if the Session ended. */
  readonly releaseEndedSession: (sessionId: string) => Effect.Effect<void>;
};

export type BrowserServiceInput = {
  /** Where screenshots live, one folder per Session. */
  readonly artifactDirectory: string;
  readonly database: DatabaseSync;
  readonly host: Omit<BrowserHostOptions, "onClosed">;
  readonly semaphore: Semaphore.Semaphore;
};

const nothing: null = JSON.parse("null");

const failure = (code: NodeRuntimeError["code"], message: string) =>
  Effect.fail(makeNodeRuntimeError(code, message));

/** The input a command id binds, so a retry replays and a reuse conflicts. */
const canonicalInput = (request: MutationRequest): readonly unknown[] => {
  switch (request.method) {
    case "browser.act": {
      const { action, key, ref, submit, text, values } = request.parameters;
      return [
        action,
        ref,
        text ?? nothing,
        submit ?? nothing,
        key ?? nothing,
        values ?? nothing,
      ];
    }
    case "browser.navigate":
      return [request.parameters.url];
    case "browser.screenshot":
      return [request.parameters.fullPage ?? false];
    case "browser.close":
    case "browser.open":
      return [];
  }
};

const commandIdentity = (
  actorId: string,
  sessionId: string,
  request: MutationRequest,
) => ({
  actorId,
  commandId: request.parameters.commandId,
  method: request.method,
  requestDigest: createHash("sha256")
    .update(
      JSON.stringify([
        "maia.browser/command/v1",
        actorId,
        request.method,
        request.parameters.commandId,
        sessionId,
        canonicalInput(request),
      ]),
    )
    .digest("hex"),
});

type CommandIdentity = ReturnType<typeof commandIdentity>;

const EVENT_TYPES = {
  "browser.act": "browser.acted",
  "browser.close": "browser.closed",
  "browser.navigate": "browser.navigated",
  "browser.open": "browser.opened",
  "browser.screenshot": "browser.screenshot.taken",
} as const;

/** What a receipt stores: the result without its envelope, and never image bytes. */
type Stored = Record<string, unknown>;

/** A result rebuilt from its receipt, checked against the operation's schema. */
const resultFrom = (
  request: MutationRequest,
  sessionId: string,
  persisted: PersistedCommandResult,
  extra: Stored = {},
): BrowserResult => {
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const stored: Stored = JSON.parse(persisted.resultJson);
  const { commandId } = request.parameters;
  const value = {
    ...stored,
    ...extra,
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
    sessionId,
  };
  switch (request.method) {
    case "browser.act":
      return browserActResultSchema.parse(value);
    case "browser.close":
      return browserCloseResultSchema.parse(value);
    case "browser.navigate":
      return browserNavigateResultSchema.parse(value);
    case "browser.open":
      return browserOpenResultSchema.parse(value);
    case "browser.screenshot":
      return browserScreenshotResultSchema.parse(value);
  }
};

/** Event payloads name what happened, never page text or URLs a page chose. */
const eventPayload = (request: MutationRequest, stored: Stored): Stored => {
  if (request.method === "browser.act")
    return { action: request.parameters.action, ref: request.parameters.ref };
  if (request.method === "browser.screenshot") return { image: stored.image };
  if (request.method === "browser.open") return { browser: stored.browser };
  if (request.method === "browser.close") return { closed: stored.closed };
  return {};
};

/**
 * The browser service over a Node database: it owns the host for the life
 * of its scope and records a receipt for every browser mutation, on the
 * `browser` aggregate named by the Session.
 */
export const makeBrowserService = (
  input: BrowserServiceInput,
): Effect.Effect<BrowserService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { database, semaphore } = input;
    const write = <TValue>(operation: (now: string) => TValue) =>
      wrapStoreWrite(semaphore, Effect.void, operation);

    /** The Node closed a context itself; the journal says why. */
    const recordClosure = (sessionId: string, reason: BrowserClosure) =>
      write((now) =>
        inImmediateTransaction(database, () => {
          appendDerivedEvent(database, {
            aggregateId: sessionId,
            aggregateType: BROWSER_AGGREGATE_TYPE,
            kind: "browser.closed",
            payloadJson: JSON.stringify({ reason, sessionId }),
            recordedAt: now,
          });
        }),
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("maia.node.browser.closure_unrecorded", error.code),
        ),
      );

    const host: BrowserHostService = yield* makeBrowserHost({
      ...input.host,
      onClosed: recordClosure,
    });

    const replay = (
      identity: CommandIdentity,
      request: MutationRequest,
      sessionId: string,
    ) =>
      wrapStoreRead(() => {
        const existing = findPersistedCommand(database, identity);
        return existing === undefined
          ? undefined
          : resultFrom(request, sessionId, existing);
      });

    const commit = (
      identity: CommandIdentity,
      request: MutationRequest,
      sessionId: string,
      stored: Stored,
    ) =>
      write((now) => {
        const revision = getAggregateRevision(database, {
          aggregateId: sessionId,
          aggregateType: BROWSER_AGGREGATE_TYPE,
        });
        return commitCommandWithMutation({
          database,
          input: {
            ...identity,
            aggregateId: sessionId,
            aggregateType: BROWSER_AGGREGATE_TYPE,
            eventPayloadJson: JSON.stringify({
              sessionId,
              ...eventPayload(request, stored),
            }),
            eventType: EVENT_TYPES[request.method],
            expectedRevision: BigInt(revision ?? "0"),
            resultJson: JSON.stringify(stored),
            targetId: sessionId,
            targetType: BROWSER_AGGREGATE_TYPE,
          },
          mutate: () => undefined,
          recordedAt: now,
        });
      });

    /** The Session must exist; only `browser.close` reaches one that ended. */
    const requireSession = (
      sessionId: string,
      method: BrowserRequest["method"],
    ) =>
      wrapStoreRead(() => readSessionState(database, sessionId)).pipe(
        Effect.flatMap((state) => {
          if (state === undefined)
            return failure("resource_not_found", "The Session was not found.");
          if (method !== "browser.close" && TERMINAL_SESSION_STATES.has(state))
            return failure(
              "browser_not_open",
              "The Session has ended, so it has no browser.",
            );
          return Effect.void;
        }),
      );

    /** Runs the action and returns what its receipt stores, plus what only the first answer carries. */
    const perform = (
      sessionId: string,
      request: MutationRequest,
    ): Effect.Effect<
      { readonly extra?: Stored; readonly stored: Stored },
      NodeRuntimeError
    > => {
      switch (request.method) {
        case "browser.open":
          return wrapStoreRead(
            () => sessionProjectGuard(database, sessionId).browserNetwork,
          ).pipe(
            Effect.flatMap((network) => host.open(sessionId, network)),
            Effect.map((opened) => ({
              stored: { browser: { ...opened, sessionId } },
            })),
          );
        case "browser.navigate":
          return Effect.map(
            host.navigate(sessionId, request.parameters.url),
            (stored) => ({ stored }),
          );
        case "browser.act": {
          const { action, ref } = request.parameters;
          return Effect.map(
            host.act(sessionId, request.parameters),
            ({ page }) => ({
              stored: { action, page, ref },
            }),
          );
        }
        case "browser.screenshot":
          return Effect.gen(function* () {
            const taken = yield* host.screenshot(
              sessionId,
              request.parameters.fullPage ?? false,
            );
            const artifact = yield* storeBrowserArtifact(
              input.artifactDirectory,
              sessionId,
              taken.png,
            );
            const image = { ...artifact, mediaType: "image/png" };
            return {
              extra: {
                image: {
                  ...image,
                  data: Buffer.from(taken.png).toString("base64"),
                },
              },
              stored: { image, page: taken.page },
            };
          });
        case "browser.close":
          return Effect.map(host.close(sessionId), (closed) => ({
            stored: { closed },
          }));
      }
    };

    const mutate = (
      actorId: string,
      sessionId: string,
      request: MutationRequest,
    ): Effect.Effect<BrowserResult, NodeRuntimeError> =>
      Effect.gen(function* () {
        const identity = commandIdentity(actorId, sessionId, request);
        const replayed = yield* replay(identity, request, sessionId);
        if (replayed !== undefined) return replayed;
        yield* requireSession(sessionId, request.method);
        const { extra, stored } = yield* perform(sessionId, request);
        const persisted = yield* commit(identity, request, sessionId, stored);
        return yield* Effect.try({
          catch: (error) =>
            makeNodeRuntimeError(
              "internal_error",
              error instanceof Error
                ? error.message
                : "The browser result is invalid.",
            ),
          try: () =>
            resultFrom(
              request,
              sessionId,
              persisted,
              persisted.duplicate ? {} : extra,
            ),
        });
      });

    const snapshot = (
      sessionId: string,
      request: Extract<BrowserRequest, { readonly method: "browser.snapshot" }>,
    ) =>
      requireSession(sessionId, request.method).pipe(
        Effect.andThen(
          host.snapshot(
            sessionId,
            request.parameters.maxBytes ?? DEFAULT_BROWSER_SNAPSHOT_BYTES,
          ),
        ),
        Effect.map((read) =>
          browserSnapshotResultSchema.parse({
            ...read,
            method: request.method,
            sessionId,
          }),
        ),
      );

    const execute: BrowserService["execute"] = (actor, request) => {
      const named = request.parameters.sessionId;
      if (
        actor.sessionId !== undefined &&
        named !== undefined &&
        named !== actor.sessionId
      )
        return failure(
          SESSION_ROLE_DENIED_ERROR_CODE,
          "A Session credential drives its own Session's browser only.",
        );
      const sessionId = actor.sessionId ?? named;
      if (sessionId === undefined)
        return failure(
          "resource_not_found",
          "Name the Session whose browser to drive with sessionId.",
        );
      return request.method === "browser.snapshot"
        ? snapshot(sessionId, request)
        : mutate(actor.actorId, sessionId, request);
    };

    const releaseEndedSession: BrowserService["releaseEndedSession"] = (
      sessionId,
    ) =>
      wrapStoreRead(() => readSessionState(database, sessionId)).pipe(
        Effect.flatMap((state) =>
          state === undefined || TERMINAL_SESSION_STATES.has(state)
            ? host.close(sessionId, "session_ended")
            : Effect.succeed(false),
        ),
        Effect.catch(() => Effect.void),
        Effect.asVoid,
      );

    return { execute, releaseEndedSession };
  });

/** A Node's own browser input: the host's memory sampler, and screenshots kept under the Node's state directory. */
export const nodeBrowserInput = (
  stateDirectory: string,
): Effect.Effect<Omit<BrowserServiceInput, "database" | "semaphore">> =>
  Effect.map(systemBrowserMemory, (memory) => ({
    artifactDirectory: join(stateDirectory, "browser-artifacts"),
    host: { memory },
  }));
