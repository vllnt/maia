import { Effect, Schema, Stdio, Stream } from "effect";

import type {
  UpdateConfirmation,
  UseConfirmation,
} from "../../../release/index.js";

import type { ReleaseCommandLine } from "./parse.js";
import { CONFIRMATION_PATTERN, DIGEST_PATTERN } from "./switch.js";

/** A preview is a short JSON text; a larger input is not one. */
const MAX_PREVIEW_CHARACTERS = 65_536;

/** A preview as `--json` prints it, bare or inside the `ok` envelope. */
const usePreviewShape = Schema.Struct({
  command: Schema.Literal("release.use"),
  plan: Schema.Struct({ digest: Schema.String }),
});
const updatePreviewShape = Schema.Struct({
  command: Schema.Literal("release.update"),
  confirmation: Schema.String,
  state: Schema.Literal("planned"),
});
const decodeUsePreview = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      usePreviewShape,
      Schema.Struct({ ok: Schema.Literal(true), result: usePreviewShape }),
    ]),
  ),
);
const decodeUpdatePreview = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Union([
      updatePreviewShape,
      Schema.Struct({ ok: Schema.Literal(true), result: updatePreviewShape }),
    ]),
  ),
);

const INVALID_PREVIEW =
  "The piped preview is invalid: pipe the output of the same command with '--json --dry-run'.";

const readStdin = Effect.gen(function* () {
  const { stdin } = yield* Stdio.Stdio;
  return yield* stdin.pipe(
    Stream.decodeText(),
    Stream.runFoldEffect(
      () => "",
      (text, chunk) =>
        text.length + chunk.length > MAX_PREVIEW_CHARACTERS
          ? Effect.fail(INVALID_PREVIEW)
          : Effect.succeed(text + chunk),
    ),
    Effect.mapError(() => INVALID_PREVIEW),
  );
});

const pipedUse = (text: string): Effect.Effect<UseConfirmation, string> =>
  decodeUsePreview(text).pipe(
    Effect.mapError(() => INVALID_PREVIEW),
    Effect.map((preview) => ("result" in preview ? preview.result : preview)),
    Effect.flatMap(({ plan }) =>
      DIGEST_PATTERN.test(plan.digest)
        ? Effect.succeed({ digest: plan.digest, kind: "digest" as const })
        : Effect.fail(INVALID_PREVIEW),
    ),
  );

const pipedUpdate = (text: string): Effect.Effect<UpdateConfirmation, string> =>
  decodeUpdatePreview(text).pipe(
    Effect.mapError(() => INVALID_PREVIEW),
    Effect.map((preview) => ("result" in preview ? preview.result : preview)),
    Effect.flatMap(({ confirmation }) => {
      const [, id, digest] = CONFIRMATION_PATTERN.exec(confirmation) ?? [];
      return id === undefined || digest === undefined
        ? Effect.fail(INVALID_PREVIEW)
        : Effect.succeed({ digest, id, kind: "id" as const });
    }),
  );

/**
 * `--confirm-stdin` confirms with the digest the piped preview printed, and
 * nothing else; the Node checks it against the plan it makes again now.
 * Fails with what is wrong with the preview.
 */
export const readPipedConfirmation = (
  command: ReleaseCommandLine,
): Effect.Effect<ReleaseCommandLine, string, Stdio.Stdio> => {
  if (command.command === "release-use" && command.piped === true) {
    const { piped: _piped, ...rest } = command;
    return readStdin.pipe(
      Effect.flatMap(pipedUse),
      Effect.map((confirmation) => ({ ...rest, confirmation })),
    );
  }
  if (command.command === "release-update" && command.piped === true) {
    const { piped: _piped, ...rest } = command;
    return readStdin.pipe(
      Effect.flatMap(pipedUpdate),
      Effect.map((confirmation) => ({ ...rest, confirmation })),
    );
  }
  return Effect.succeed(command);
};
