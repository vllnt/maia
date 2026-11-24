import type {
  ProjectKnowledgeAddConfirmParameters,
  ProjectKnowledgeRemoveConfirmParameters,
} from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { CliArgumentError } from "../command-line/input/index.js";
import type { CliNodeEffect } from "../local-node/index.js";

import type { ProjectKnowledgeCliDependencies } from "./client.js";
import type { KnowledgeChangeInput } from "./input.js";
import { type KnowledgeSource, manifestOf } from "./sources.js";

/** The revision a change expects: the person's, or the one the Project's set holds now. */
export const revisionOf = (
  client: Pick<ProjectKnowledgeCliDependencies, "listProjectKnowledge">,
  input: KnowledgeChangeInput,
): CliNodeEffect<string> =>
  input.expectedRevision === undefined
    ? Effect.map(
        client.listProjectKnowledge({ projectId: input.projectId }),
        (listed) =>
          listed.ok ? { ok: true, value: listed.value.revision } : listed,
      )
    : Effect.succeed({ ok: true, value: input.expectedRevision });

const otherInput = () =>
  new CliArgumentError(
    "The piped preview is for other input than this command names; preview it again with '--dry-run'.",
  );

const sameFiles = (
  previewed: ProjectKnowledgeAddConfirmParameters["files"],
  local: ProjectKnowledgeAddConfirmParameters["files"],
): boolean =>
  previewed.length === local.length &&
  previewed.every((file, index) => {
    const other = local[index];
    return other?.path === file.path && other.sha256 === file.sha256;
  });

/**
 * Holds a confirmation to the Project and the exact bytes this command names.
 * A piped preview binds files the command reads again, so a file that changed
 * since the preview stops the command before any chunk moves.
 */
export const requireSameAdd = (
  confirmation: ProjectKnowledgeAddConfirmParameters,
  input: KnowledgeChangeInput,
  sources: readonly KnowledgeSource[],
): Effect.Effect<ProjectKnowledgeAddConfirmParameters, CliArgumentError> =>
  confirmation.projectId === input.projectId &&
  sameFiles(confirmation.files, manifestOf(sources))
    ? Effect.succeed(confirmation)
    : Effect.fail(otherInput());

/** Holds a confirmation to the Project and the paths this command names. */
export const requireSameRemoval = (
  confirmation: ProjectKnowledgeRemoveConfirmParameters,
  input: KnowledgeChangeInput,
): Effect.Effect<ProjectKnowledgeRemoveConfirmParameters, CliArgumentError> =>
  confirmation.projectId === input.projectId &&
  confirmation.paths.length === input.names.length &&
  confirmation.paths.every((path, index) => path === input.names[index])
    ? Effect.succeed(confirmation)
    : Effect.fail(otherInput());
