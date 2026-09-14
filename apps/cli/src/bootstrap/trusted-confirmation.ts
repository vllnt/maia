import { createHash } from "node:crypto";

import { Clock, Context, Effect, Schema, type Scope } from "effect";

// Internal prototype; no public operation or SDK binding exists yet.
import {
  teamWorkspaceBootstrapPreviewParametersEffectSchema as intentSchema,
  teamWorkspaceBootstrapPreviewResultEffectSchema as previewSchema,
} from "../../../../packages/protocol/dist/team-workspace/effect-schema.js";

export class BootstrapTerminalError extends Error {
  readonly _tag = "BootstrapTerminalError";
  constructor(
    readonly code: "expired" | "invalid_binding" | "refused" | "unavailable",
  ) {
    super(`Bootstrap terminal confirmation rejected: ${code}.`);
  }
}

/** Trusted composition, never an argv/env/stdin-provided capability.
 * Acquisition must own a controlling terminal and register its close finalizer.
 * Refuse non-TTY stdin even when a controlling terminal exists, but NEVER read
 * approval from stdin. Reads must be interruptible, enforce the byte bound while
 * reading, and return one line without its LF/CRLF terminator (undefined on EOF).
 * This prototype supplies no qualified native adapter.
 */
export class BootstrapTrustedTerminal extends Context.Service<
  BootstrapTrustedTerminal,
  {
    readonly open: Effect.Effect<
      {
        readonly readLine: (
          maxBytes: number,
        ) => Effect.Effect<string | undefined, BootstrapTerminalError>;
        readonly write: (
          text: string,
        ) => Effect.Effect<void, BootstrapTerminalError>;
      },
      BootstrapTerminalError,
      Scope.Scope
    >;
  }
>()("@maiaos/cli/bootstrap/TrustedTerminal") {}

const reject = (code: BootstrapTerminalError["code"]) =>
  Effect.fail(new BootstrapTerminalError(code));
const strict = { onExcessProperty: "error", reportInput: false } as const;
const ttl = 120_000;
type Preview = typeof previewSchema.Type;
type Intent = typeof intentSchema.Type;
// Keep the v1 Node canonical flat keys lexicographically ordered.
const canonicalInput = (intent: Intent, preview: Preview) => ({
  clientId: preview.clientId,
  commandId: intent.commandId,
  deviceId: preview.deviceId,
  expectedBootstrapRevision: intent.expectedBootstrapRevision,
  method: "team-workspace.bootstrap.apply",
  nodeEpoch: preview.nodeEpoch,
  nodeId: preview.nodeId,
  ownerDisplayName: intent.ownerDisplayName,
  previewId: preview.previewId,
  schemaVersion: intent.schemaVersion,
  teamWorkspaceId: preview.teamWorkspaceId,
  userId: preview.userId,
  workspaceName: intent.workspaceName,
});
// Escape formatting/bidi controls as well as JSON controls. Code-unit escaping
// preserves supplementary characters as JSON surrogate pairs.
const visible = (value: unknown) =>
  JSON.stringify(value, undefined, 2).replaceAll(
    /[\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) =>
      Array.from({ length: character.length }, (_, index) => {
        // eslint-disable-next-line unicorn/prefer-code-point -- JSON escapes encode UTF-16 code units, not code points.
        return `\\u${character.charCodeAt(index).toString(16).padStart(4, "0")}`;
      }).join(""),
  );
const remainingTime = (preview: Preview) =>
  Effect.gen(function* () {
    const issued = Date.parse(preview.issuedAt);
    const expires = Date.parse(preview.expiresAt);
    if (
      !Number.isFinite(issued) ||
      !Number.isFinite(expires) ||
      expires - issued !== ttl
    )
      return yield* reject("invalid_binding");
    const now = yield* Clock.currentTimeMillis;
    if (now < issued || now >= expires) return yield* reject("expired");
    return expires - now;
  });
const bind = (intent: Intent, preview: Preview) =>
  Effect.gen(function* () {
    const canonical = canonicalInput(intent, preview);
    const digest = yield* Effect.sync(
      () =>
        `sha256:${createHash("sha256").update(JSON.stringify(canonical), "utf8").digest("hex")}`,
    );
    if (
      digest !== preview.inputDigest ||
      intent.commandId !== preview.commandId ||
      new Set([
        preview.clientId,
        preview.deviceId,
        preview.nodeId,
        preview.previewId,
        preview.teamWorkspaceId,
        preview.userId,
      ]).size !== 6
    )
      return yield* reject("invalid_binding");
    return `${visible({ ...preview, ...canonical, previewMethod: preview.method })}\nType exactly YES ${preview.previewId}\n`;
  });
const promptTerminal = (preview: Preview, prompt: string) =>
  Effect.gen(function* () {
    const service = yield* BootstrapTrustedTerminal;
    const terminal = yield* service.open;
    yield* remainingTime(preview);
    yield* terminal.write(prompt);
    yield* remainingTime(preview);
    const line = yield* terminal.readLine(132);
    yield* remainingTime(preview);
    if (
      line === undefined ||
      new TextEncoder().encode(line).byteLength > 132 ||
      line !== `YES ${preview.previewId}`
    )
      return yield* reject("refused");
    return {
      commandId: preview.commandId,
      inputDigest: preview.inputDigest,
      nodeEpoch: preview.nodeEpoch,
      previewId: preview.previewId,
    };
  });

/** Returns a locally reviewed binding; not Node authority or an FD 3 frame. */
export const confirmBootstrapPreview = (
  originalIntent: unknown,
  result: unknown,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const intent = yield* Schema.decodeUnknownEffect(
        intentSchema,
        strict,
      )(originalIntent).pipe(
        Effect.mapError(() => new BootstrapTerminalError("invalid_binding")),
      );
      const decoded = yield* Schema.decodeUnknownEffect(
        previewSchema,
        strict,
      )(result).pipe(
        Effect.mapError(() => new BootstrapTerminalError("invalid_binding")),
      );
      // Capture caller-derived primitives before opening or waiting on the terminal.
      const preview = { ...decoded };
      const prompt = yield* bind(intent, preview);
      const budget = yield* remainingTime(preview);
      return yield* promptTerminal(preview, prompt).pipe(
        Effect.timeoutOrElse({
          duration: budget,
          orElse: () => reject("expired"),
        }),
      );
    }),
  );
