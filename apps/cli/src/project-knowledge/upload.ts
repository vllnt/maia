import type {
  ProjectKnowledgeAddCommitResult,
  ProjectKnowledgeAddConfirmParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import type { CliNodeEffect, CliNodeResult } from "../local-node/index.js";

import type { ProjectKnowledgeCliDependencies } from "./client.js";
import { chunksOf, type KnowledgeSource, sha256Of } from "./sources.js";

type Sender = Pick<
  ProjectKnowledgeCliDependencies,
  "sendProjectKnowledgeChunk"
>;

type Upload = Pick<
  ProjectKnowledgeAddConfirmParameters,
  "commandId" | "projectId"
>;

/** A step that has gone on without a value to carry. */
const proceeded: CliNodeResult<undefined> = { ok: true, value: undefined };

/**
 * Sends each chunk in order and stops at the first the Node refuses, so a
 * refusal ends the upload where it happened. A chunk travels as base64 with its
 * own digest and its offset in the file.
 */
const sendChunks = (
  client: Sender,
  upload: Upload,
  chunks: ReturnType<typeof chunksOf>,
): CliNodeEffect<undefined> => {
  const [chunk, ...rest] = chunks;
  if (chunk === undefined) return Effect.succeed(proceeded);
  return Effect.flatMap(
    client.sendProjectKnowledgeChunk({
      commandId: upload.commandId,
      data: Buffer.from(chunk.bytes).toString("base64"),
      offset: chunk.offset,
      path: chunk.path,
      projectId: upload.projectId,
      sha256: sha256Of(chunk.bytes),
    }),
    (sent) =>
      sent.ok ? sendChunks(client, upload, rest) : Effect.succeed(sent),
  );
};

/**
 * Opens the upload the confirmation earned, sends every file in chunks and
 * commits them. The commit is the one step that makes files visible; a
 * refusal anywhere earlier leaves the Project's set unchanged.
 */
export const uploadKnowledge = (
  client: ProjectKnowledgeCliDependencies,
  confirmation: ProjectKnowledgeAddConfirmParameters,
  sources: readonly KnowledgeSource[],
): CliNodeEffect<ProjectKnowledgeAddCommitResult> => {
  const { commandId, projectId } = confirmation;
  return Effect.flatMap(
    client.confirmProjectKnowledgeAdd(confirmation),
    (opened) => {
      if (!opened.ok) return Effect.succeed(opened);
      return Effect.flatMap(
        sendChunks(
          client,
          { commandId, projectId },
          sources.flatMap((source) => chunksOf(source)),
        ),
        (sent) =>
          sent.ok
            ? client.commitProjectKnowledgeAdd({ commandId, projectId })
            : Effect.succeed(sent),
      );
    },
  );
};
