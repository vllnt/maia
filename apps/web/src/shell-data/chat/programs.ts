import { Effect } from "effect";
import { constUndefined } from "effect/Function";

import { readNode, writeNode } from "../../connection";
import type { SwitchTarget } from "../../preview-shell";
import type { PlacementRefusal } from "../../preview-shell/chat-tools";
import { readPlacement } from "../machines";
import { codingOf, type ReadingSessions } from "../review";

import {
  changedPathsOf,
  type ForkPreview,
  placementRefusalOf,
  type SwitchPreview,
} from "./map";

const NO_FILES: readonly string[] = [];

/**
 * The paths each Session changed (`session.diff` with counts and no patch), read
 * side by side. A Session without a worktree links no file and never asks for a
 * diff (`reading` remembers which have one); a read the Node refuses links no
 * file either.
 */
export const readChangedFiles = (
  sessionIds: readonly string[],
  reading: ReadingSessions,
) =>
  Effect.forEach(
    sessionIds,
    (sessionId) =>
      codingOf(sessionId, reading).pipe(
        Effect.flatMap((coding) =>
          coding
            ? readNode((client, options) =>
                client.diffSession({ sessionId, stat: true }, options),
              ).pipe(Effect.map(changedPathsOf))
            : Effect.succeed(NO_FILES),
        ),
        Effect.orElseSucceed(() => NO_FILES),
        Effect.map((paths) => [sessionId, paths] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((entries) => new Map(entries)));

/**
 * What a new Session of each executor would meet on this Node
 * (`session.placement.show`, side by side), by executor: the refusals
 * alone. A read that fails blocks nothing, so the page never holds a send
 * on a missing answer.
 */
export const readPlacementRefusals = (executors: readonly string[]) =>
  Effect.forEach(
    executors,
    (executor) =>
      readPlacement(executor).pipe(
        Effect.map(placementRefusalOf),
        Effect.orElseSucceed(constUndefined),
        Effect.map((refusal) => [executor, refusal] as const),
      ),
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      (entries): ReadonlyMap<string, PlacementRefusal> =>
        new Map(
          entries.flatMap(([executor, refusal]) =>
            refusal === undefined ? [] : [[executor, refusal] as const],
          ),
        ),
    ),
  );

/** Asks the Node what forking a Session from its newest turn would do (`session.fork.preview`). Nothing changes yet. */
export const previewFork = (sessionId: string) =>
  writeNode((client, { commandId, options }) =>
    client.call("session.fork.preview", { commandId, sessionId }, options),
  );

/**
 * Confirms a previewed fork (`session.fork.confirm`): it repeats what the
 * preview bound, under the preview's own command id, so a retry reconciles
 * with the first attempt's receipt instead of forking twice.
 */
export const confirmFork = (preview: ForkPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.fork.confirm",
        {
          ...(preview.checkpoint === undefined
            ? {}
            : { checkpoint: preview.checkpoint }),
          commandId,
          expectedRevision: preview.expectedRevision,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          sessionId: preview.sessionId,
          turnId: preview.turnId,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

/** Asks the Node what moving a Session to another executor or model would do (`session.switch.preview`). Nothing changes yet. */
export const previewSwitch = (sessionId: string, target: SwitchTarget) =>
  writeNode((client, { commandId, options }) =>
    client.call(
      "session.switch.preview",
      { commandId, sessionId, target },
      options,
    ),
  );

/**
 * Confirms a previewed switch (`session.switch.confirm`) under the preview's
 * own command id, as a fork does: a retry reconciles with the first
 * attempt's receipt instead of starting a second Session.
 */
export const confirmSwitch = (preview: SwitchPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.switch.confirm",
        {
          commandId,
          expectedRevision: preview.expectedRevision,
          inputDigest: preview.inputDigest,
          proof: preview.proof,
          sessionId: preview.sessionId,
          target: preview.target,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

/**
 * Starts the Session a fork or switch created (`session.start`), which the
 * Node leaves idle, so it takes the next message. Its command id derives
 * from the confirm's, so a retry reconciles with the first start.
 */
export const startSuccessor = (
  confirmCommandId: string,
  session: { readonly id: string; readonly revision: string },
) =>
  writeNode(
    (client, { commandId, options }) =>
      client.startSession(
        {
          commandId,
          expectedRevision: session.revision,
          sessionId: session.id,
        },
        options,
      ),
    `${confirmCommandId}.start`,
  );
