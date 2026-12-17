import { createHash } from "node:crypto";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import {
  BROWSER_AGGREGATE_TYPE,
  browserActResultSchema,
  browserCloseResultSchema,
  browserNavigateResultSchema,
  browserOpenResultSchema,
  browserPreviewStartResultSchema,
  browserPreviewStopResultSchema,
  browserScreenshotResultSchema,
  browserSnapshotResultSchema,
  DEFAULT_BROWSER_SNAPSHOT_BYTES,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  Deferred,
  Effect,
  Option,
  Schema,
  type Scope,
  Semaphore,
} from "effect";
import { constVoid } from "effect/Function";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import {
  listSessionPortLeases,
  readSessionState,
  systemPortProbe,
  TERMINAL_SESSION_STATES,
} from "../port-lease/index.js";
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

import {
  type BrowserArtifact,
  pngSize,
  readBrowserArtifact,
  storeBrowserArtifact,
} from "./artifacts.js";
import { detectBrowserAutomation, nodeSearchPath } from "./automation.js";
import {
  type BrowserHostOptions,
  type BrowserHostService,
  makeBrowserHost,
} from "./host.js";
import { systemBrowserMemory } from "./memory.js";
import { BROWSER_VIEWPORT, type BrowserClosure } from "./policy.js";
import {
  type PreviewEnding,
  type Previews,
  type PreviewServers,
  startPreview,
  stopAllPreviews,
  stopEndedPreview,
  stopPreview,
} from "./preview.js";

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
  /** Each Session's confirmed dev server; a Node without it previews none. */
  readonly previewServers?: PreviewServers;
  readonly semaphore: Semaphore.Semaphore;
};

const failure = (code: NodeRuntimeError["code"], message: string) =>
  Effect.fail(makeNodeRuntimeError(code, message));

/** The input a command id binds, so a retry replays and a reuse conflicts; JSON writes an absent field as null. */
const canonicalInput = (request: MutationRequest): readonly unknown[] => {
  switch (request.method) {
    case "browser.act": {
      const { action, key, ref, submit, text, values } = request.parameters;
      return [action, ref, text, submit, key, values];
    }
    case "browser.navigate":
      return [request.parameters.url];
    case "browser.screenshot": {
      const { before, fullPage } = request.parameters;
      return before === undefined
        ? [fullPage ?? false]
        : [fullPage ?? false, before];
    }
    case "browser.preview.start":
      return [request.parameters.leaseId];
    case "browser.close":
    case "browser.open":
    case "browser.preview.stop":
      return [];
  }
};

/** A mutation on one Session's browser. */
type Target = {
  readonly request: MutationRequest;
  readonly sessionId: string;
};

const commandIdentity = (actorId: string, { request, sessionId }: Target) => ({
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
  "browser.preview.start": "browser.preview.started",
  "browser.preview.stop": "browser.preview.stopped",
  "browser.screenshot": "browser.screenshot.taken",
} as const;

/** What a receipt stores: the result without its envelope, and never image bytes. */
type Stored = Record<string, unknown>;

const decodeStored = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

/** Checks a rebuilt result against its operation's schema. */
const parseResult = (method: MutationRequest["method"], value: Stored) => {
  switch (method) {
    case "browser.act":
      return browserActResultSchema.parse(value);
    case "browser.close":
      return browserCloseResultSchema.parse(value);
    case "browser.navigate":
      return browserNavigateResultSchema.parse(value);
    case "browser.open":
      return browserOpenResultSchema.parse(value);
    case "browser.preview.start":
      return browserPreviewStartResultSchema.parse(value);
    case "browser.preview.stop":
      return browserPreviewStopResultSchema.parse(value);
    case "browser.screenshot":
      return browserScreenshotResultSchema.parse(value);
  }
};

const invalidResult = (error: unknown) =>
  makeNodeRuntimeError(
    "internal_error",
    error instanceof Error ? error.message : "The browser result is invalid.",
  );

/** A result rebuilt from its receipt, with what the first answer alone carries. */
const resultFrom = (
  { request, sessionId }: Target,
  persisted: PersistedCommandResult,
  extra: Stored = {},
): Effect.Effect<BrowserResult, NodeRuntimeError> => {
  if (persisted.method !== request.method)
    return failure(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const { commandId } = request.parameters;
  return decodeStored(persisted.resultJson).pipe(
    Effect.mapError(invalidResult),
    Effect.flatMap((stored) =>
      Effect.try({
        catch: invalidResult,
        try: () =>
          parseResult(request.method, {
            ...stored,
            ...extra,
            commandId,
            delivery: persisted.duplicate ? "duplicate" : "new",
            method: request.method,
            receipt: commandReceiptFromPersisted(commandId, persisted),
            sessionId,
          }),
      }),
    ),
  );
};

/** Event payloads name what happened, never page text or URLs a page chose. */
const eventPayload = (request: MutationRequest, stored: Stored): Stored => {
  if (request.method === "browser.act")
    return { action: request.parameters.action, ref: request.parameters.ref };
  if (request.method === "browser.screenshot") return { image: stored.image };
  if (request.method === "browser.open") return { browser: stored.browser };
  if (request.method === "browser.close") return { closed: stored.closed };
  if (request.method === "browser.preview.start")
    return { preview: stored.preview };
  if (request.method === "browser.preview.stop")
    return { stopped: stored.stopped };
  return {};
};

type Journal = {
  readonly database: DatabaseSync;
  readonly semaphore: Semaphore.Semaphore;
};

type ServiceContext = Journal & {
  readonly artifactDirectory: string;
  readonly host: BrowserHostService;
  readonly previews: Previews;
  /**
   * One screenshot at a time, from its checks to its receipt, so another
   * screenshot's pruning cannot drop a pair's before capture first.
   */
  readonly screenshots: Semaphore.Semaphore;
};

const write = <TValue>(journal: Journal, operation: (now: string) => TValue) =>
  wrapStoreWrite(journal.semaphore, Effect.void, operation);

/** The Node closed a context itself; the journal says why. */
const recordClosure =
  (journal: Journal) => (sessionId: string, reason: BrowserClosure) =>
    write(journal, (now) => {
      inImmediateTransaction(journal.database, () => {
        appendDerivedEvent(journal.database, {
          aggregateId: sessionId,
          aggregateType: BROWSER_AGGREGATE_TYPE,
          kind: "browser.closed",
          payloadJson: JSON.stringify({ reason, sessionId }),
          recordedAt: now,
        });
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("maia.node.browser.closure_unrecorded", error.code),
      ),
    );

/** A preview ended without a request; the journal says how. */
const recordPreviewEnding =
  (journal: Journal) =>
  (sessionId: string, { kind, ...detail }: PreviewEnding) =>
    write(journal, (now) => {
      inImmediateTransaction(journal.database, () => {
        appendDerivedEvent(journal.database, {
          aggregateId: sessionId,
          aggregateType: BROWSER_AGGREGATE_TYPE,
          kind,
          payloadJson: JSON.stringify({ ...detail, sessionId }),
          recordedAt: now,
        });
      });
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("maia.node.browser.preview_unrecorded", error.code),
      ),
    );

const replay = (
  context: ServiceContext,
  identity: CommandIdentity,
  target: Target,
) =>
  wrapStoreRead(() => findPersistedCommand(context.database, identity)).pipe(
    Effect.flatMap((existing) =>
      existing === undefined
        ? Effect.succeedNone
        : Effect.map(resultFrom(target, existing), Option.some),
    ),
  );

type Commit = {
  readonly identity: CommandIdentity;
  readonly stored: Stored;
  readonly target: Target;
};

const commit = (
  context: ServiceContext,
  { identity, stored, target }: Commit,
) =>
  write(context, (now) => {
    const { request, sessionId } = target;
    const aggregate = {
      aggregateId: sessionId,
      aggregateType: BROWSER_AGGREGATE_TYPE,
    };
    const revision = getAggregateRevision(context.database, aggregate);
    return commitCommandWithMutation({
      database: context.database,
      input: {
        ...identity,
        ...aggregate,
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
      mutate: constVoid,
      recordedAt: now,
    });
  });

/** Requests that still reach a Session that ended: they stop what it held. */
const ENDED_SESSION_METHODS = new Set<BrowserRequest["method"]>([
  "browser.close",
  "browser.preview.stop",
]);

/** The Session must exist; a close or a preview stop alone reaches one that ended. */
const requireSession = (
  context: ServiceContext,
  sessionId: string,
  method: BrowserRequest["method"],
) =>
  wrapStoreRead(() => readSessionState(context.database, sessionId)).pipe(
    Effect.flatMap((state) => {
      if (state === undefined)
        return failure("resource_not_found", "The Session was not found.");
      if (
        !ENDED_SESSION_METHODS.has(method) &&
        TERMINAL_SESSION_STATES.has(state)
      )
        return failure(
          "browser_not_open",
          "The Session has ended, so it has no browser.",
        );
      return Effect.void;
    }),
  );

type Performed = { readonly extra?: Stored; readonly stored: Stored };

type PngSize = ReturnType<typeof pngSize>;

/** A capture a pair compares: its stored artifact, its URL and its size in pixels. */
type Capture = {
  readonly image: BrowserArtifact;
  readonly size: PngSize;
  readonly url: string;
};

const earlierCapture = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      image: Schema.Struct({
        artifactId: Schema.String,
        bytes: Schema.Number,
        sha256: Schema.String,
      }),
      page: Schema.Struct({ url: Schema.String }),
    }),
  ),
);

/** The receipt of this Session's screenshot that stored `artifactId`. */
const screenshotReceipt = (
  context: ServiceContext,
  sessionId: string,
  artifactId: string,
) =>
  wrapStoreRead(() =>
    context.database
      .prepare(
        `SELECT result_json AS resultJson FROM command_receipts
         WHERE target_type = ? AND target_id = ? AND method = 'browser.screenshot'
           AND json_extract(result_json, '$.image.artifactId') = ?`,
      )
      .get(BROWSER_AGGREGATE_TYPE, sessionId, artifactId),
  ).pipe(Effect.map((row) => earlierCapture(row?.resultJson)));

const sha256Of = (png: Uint8Array): string =>
  createHash("sha256").update(png).digest("hex");

/**
 * The Session's earlier screenshot a pair names as its before: a receipt on
 * this Session's browser records it, and its stored PNG still matches.
 */
const beforeCapture = (
  context: ServiceContext,
  sessionId: string,
  artifactId: string,
): Effect.Effect<Capture, NodeRuntimeError> =>
  Effect.gen(function* () {
    const recorded = yield* screenshotReceipt(context, sessionId, artifactId);
    if (Option.isNone(recorded))
      return yield* failure(
        "resource_not_found",
        "No screenshot of this Session's browser stored the before capture: take the before screenshot again.",
      );
    const { image, page } = recorded.value;
    const stored = yield* readBrowserArtifact(
      context.artifactDirectory,
      sessionId,
      artifactId,
    );
    if (Option.isNone(stored) || sha256Of(stored.value) !== image.sha256)
      return yield* failure(
        "resource_not_found",
        "The Node no longer holds the before capture unchanged: take the before screenshot again.",
      );
    return { image, size: pngSize(stored.value), url: page.url };
  });

/** Refuses an after capture that shows another URL or size than the before one. */
const matchPair = (
  before: Capture,
  after: Pick<Capture, "size" | "url">,
): Effect.Effect<void, NodeRuntimeError> =>
  before.url === after.url &&
  before.size !== undefined &&
  before.size.width === after.size?.width &&
  before.size.height === after.size.height
    ? Effect.void
    : failure(
        "browser_pair_mismatch",
        "The before capture shows another URL or viewport: capture the same URL's viewport.",
      );

const pairOf = (before: Capture, after: BrowserArtifact, url: string) => {
  const { artifactId, bytes, sha256 } = before.image;
  return {
    after,
    before: { artifactId, bytes, sha256 },
    url,
    viewport: BROWSER_VIEWPORT,
  };
};

/**
 * Takes the screenshot and keeps it as the Session's artifact; the first
 * answer carries its bytes. A named `before` capture makes the two a pair
 * of one URL and viewport. The Node refuses the pair, before it stores the
 * after capture or records a receipt, when it cannot prove the before
 * capture or the two differ; storing the after capture keeps the before.
 */
const takeScreenshot = (
  context: ServiceContext,
  sessionId: string,
  parameters: { readonly before?: string; readonly fullPage?: boolean },
) =>
  Effect.gen(function* () {
    const { before: beforeId, fullPage = false } = parameters;
    const before =
      beforeId === undefined
        ? undefined
        : yield* beforeCapture(context, sessionId, beforeId);
    const { page, png } = yield* context.host.screenshot(sessionId, fullPage);
    if (before !== undefined)
      yield* matchPair(before, { size: pngSize(png), url: page.url });
    const artifact = yield* storeBrowserArtifact(
      context.artifactDirectory,
      sessionId,
      { keep: beforeId, png },
    );
    const image = { ...artifact, mediaType: "image/png" };
    const pair =
      before === undefined ? {} : { pair: pairOf(before, artifact, page.url) };
    const data = Buffer.from(png).toString("base64");
    return {
      extra: { image: { ...image, data } },
      stored: { image, page, ...pair },
    };
  });

const openFor = (context: ServiceContext, sessionId: string) =>
  wrapStoreRead(
    () => sessionProjectGuard(context.database, sessionId).browserNetwork,
  ).pipe(
    Effect.flatMap((network) => context.host.open(sessionId, network)),
    Effect.map((opened) => ({
      stored: { browser: { ...opened, sessionId } },
    })),
  );

const actFor = (
  context: ServiceContext,
  sessionId: string,
  parameters: Extract<
    MutationRequest,
    { readonly method: "browser.act" }
  >["parameters"],
) =>
  Effect.map(context.host.act(sessionId, parameters), ({ page }) => ({
    stored: { action: parameters.action, page, ref: parameters.ref },
  }));

/** Starts or stops the Session's dev server preview. */
const previewFor = (
  { previews }: ServiceContext,
  sessionId: string,
  request: Extract<
    BrowserRequest,
    { readonly method: "browser.preview.start" | "browser.preview.stop" }
  >,
): Effect.Effect<Performed, NodeRuntimeError> =>
  request.method === "browser.preview.start"
    ? Effect.map(
        startPreview(previews, sessionId, request.parameters.leaseId),
        (preview) => ({ stored: { preview } }),
      )
    : Effect.map(stopPreview(previews, sessionId), (stopped) => ({
        stored: { stopped },
      }));

/** Runs the action and returns what its receipt stores, plus what the first answer alone carries. */
const perform = (
  context: ServiceContext,
  { request, sessionId }: Target,
): Effect.Effect<Performed, NodeRuntimeError> => {
  const { host } = context;
  switch (request.method) {
    case "browser.open":
      return openFor(context, sessionId);
    case "browser.navigate":
      return Effect.map(
        host.navigate(sessionId, request.parameters.url),
        (stored) => ({ stored }),
      );
    case "browser.act":
      return actFor(context, sessionId, request.parameters);
    case "browser.screenshot":
      return takeScreenshot(context, sessionId, request.parameters);
    case "browser.close":
      return Effect.map(host.close(sessionId), (closed) => ({
        stored: { closed },
      }));
    case "browser.preview.start":
    case "browser.preview.stop":
      return previewFor(context, sessionId, request);
  }
};

const mutate = (context: ServiceContext, actorId: string, target: Target) =>
  Effect.gen(function* () {
    const identity = commandIdentity(actorId, target);
    const replayed = yield* replay(context, identity, target);
    if (Option.isSome(replayed)) return replayed.value;
    yield* requireSession(context, target.sessionId, target.request.method);
    const { extra, stored } = yield* perform(context, target);
    const persisted = yield* commit(context, { identity, stored, target });
    return yield* resultFrom(
      target,
      persisted,
      persisted.duplicate ? {} : extra,
    );
  }).pipe(
    target.request.method === "browser.screenshot"
      ? context.screenshots.withPermits(1)
      : (effect) => effect,
  );

const snapshot = (
  context: ServiceContext,
  sessionId: string,
  request: Extract<BrowserRequest, { readonly method: "browser.snapshot" }>,
) =>
  requireSession(context, sessionId, request.method).pipe(
    Effect.andThen(
      context.host.snapshot(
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

const execute =
  (context: ServiceContext): BrowserService["execute"] =>
  (actor, request) => {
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
      ? snapshot(context, sessionId, request)
      : mutate(context, actor.actorId, { request, sessionId });
  };

const releaseEndedSession =
  (context: ServiceContext): BrowserService["releaseEndedSession"] =>
  (sessionId) =>
    wrapStoreRead(() => readSessionState(context.database, sessionId)).pipe(
      Effect.flatMap((state) =>
        state === undefined || TERMINAL_SESSION_STATES.has(state)
          ? stopEndedPreview(context.previews, sessionId).pipe(
              Effect.andThen(context.host.close(sessionId, "session_ended")),
            )
          : Effect.succeed(false),
      ),
      Effect.catch(() => Effect.void),
      Effect.asVoid,
    );

/** The service's dev server previews, which its scope stops as it ends. */
const makePreviews = (
  { database, previewServers, semaphore }: BrowserServiceInput,
  host: BrowserHostService,
): Effect.Effect<Previews, never, Scope.Scope> =>
  Effect.gen(function* () {
    const previews: Previews = {
      ...(previewServers === undefined ? {} : { previewServers }),
      closed: yield* Deferred.make<true>(),
      host,
      onEnded: recordPreviewEnding({ database, semaphore }),
      ports: new Map(),
      probe: systemPortProbe,
      readLeases: (sessionId) => listSessionPortLeases(database, sessionId),
      scope: yield* Effect.scope,
      slots: new Map(),
    };
    yield* Effect.addFinalizer(() => stopAllPreviews(previews));
    return previews;
  });
/**
 * The browser service over a Node database: it owns the host for the life
 * of its scope and records a receipt for every browser mutation, on the
 * Session's `browser` record.
 */
export const makeBrowserService = (
  input: BrowserServiceInput,
): Effect.Effect<BrowserService, never, Scope.Scope> =>
  Effect.gen(function* () {
    const { artifactDirectory, database, host: hostInput, semaphore } = input;
    const host = yield* makeBrowserHost({
      ...hostInput,
      onClosed: recordClosure({ database, semaphore }),
    });
    const previews = yield* makePreviews(input, host);
    const context: ServiceContext = {
      artifactDirectory,
      database,
      host,
      previews,
      screenshots: yield* Semaphore.make(1),
      semaphore,
    };
    return {
      execute: execute(context),
      releaseEndedSession: releaseEndedSession(context),
    };
  });

/**
 * A Node's own browser input: the host's memory sampler, the external
 * automation CLI when the Node's PATH holds its pinned release, and
 * screenshots kept under the Node's state directory.
 */
export const nodeBrowserInput = (
  stateDirectory: string,
): Effect.Effect<Omit<BrowserServiceInput, "database" | "semaphore">> =>
  Effect.all([
    systemBrowserMemory,
    Effect.flatMap(nodeSearchPath, detectBrowserAutomation),
  ]).pipe(
    Effect.map(([memory, automation]) => ({
      artifactDirectory: join(stateDirectory, "browser-artifacts"),
      host: Option.match(automation, {
        onNone: () => ({ memory }),
        onSome: (found) => ({ automation: found, memory }),
      }),
    })),
  );
