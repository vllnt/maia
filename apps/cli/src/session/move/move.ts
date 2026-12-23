import { isDeepStrictEqual } from "node:util";

import type { ProtocolError, Session } from "@maiaos/sdk";
import { Effect } from "effect";

import {
  decodeJsonText,
  exitCodeOf,
  fields,
  labelCells,
  reportError,
  writeSuccess,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  LOCAL_NODE,
} from "../../command-line/input/index.js";
import { runTwoPhase } from "../../command-line/two-phase/index.js";
import type { CliNodeResult } from "../../local-node/index.js";

import { applyMove } from "./apply.js";
import type { MoveContext, MoveEffect } from "./context.js";
import {
  type Done,
  type Intent,
  labelsOf,
  type Move,
  ok,
  type Route,
  utf8,
} from "./model.js";
import { moveCommandId, readMove, readRequest } from "./read.js";

/**
 * What a move carries, in the words a person confirms: the summary and
 * nothing else, so no native history and no code.
 */
const CARRIES = "summary";

const CARRIES_TEXT =
  "the summary only; no native history and no code moves with it";

/** A coding Session's work stays on its own Node's branch; the move never copies or deletes it. */
const worktreeOf = ({ worktree }: Session, node: string) =>
  worktree === undefined ? undefined : { branch: worktree.branch, node };

/** The steps a move takes, in order, as a person confirms them. */
const stepsOf = (move: Move, worktree: ReturnType<typeof worktreeOf>) => {
  const { projectId, request, session, sourceNode } = move;
  const { noStart, toNode } = request;
  return [
    noStart
      ? `Record the seed as a context note on Project ${projectId} and create a Session on ${toNode} that starts nothing.`
      : `Create a Session on ${toNode}; it does not start yet.`,
    `Stop and archive ${session.id} on ${sourceNode} with the summary "Moved to ${toNode}:<new Session>".`,
    ...(worktree === undefined
      ? []
      : [
          `The archive commits any uncommitted work to branch ${worktree.branch} on ${sourceNode}. The branch stays there, is not copied to ${toNode} and is never deleted; the checkout folder is removed later, only once clean.`,
        ]),
    ...(noStart
      ? []
      : [`Start the new Session on ${toNode} and send it the summary.`]),
  ];
};

const previewOf = (move: Move) => {
  const { plan, projectId, request, session, sourceNode, summary } = move;
  const worktree = worktreeOf(session, sourceNode);
  return {
    carries: CARRIES,
    labels: labelsOf(sourceNode, session.id),
    source: {
      node: sourceNode,
      revision: session.revision,
      sessionId: session.id,
    },
    started: !request.noStart,
    steps: stepsOf(move, worktree),
    summary: { bytes: utf8.encode(summary).byteLength, from: request.from },
    target: { node: request.toNode, projectId, workspaceId: plan.workspaceId },
    ...(worktree === undefined ? {} : { worktree }),
  };
};

/** The commands that send the seed as the new Session's first turn, in order. */
const laterCommands = (node: string, done: Done): string[] | undefined => {
  const { archived, revision, seedNoteId, sessionId } = done;
  if (!archived || revision === undefined || seedNoteId === undefined)
    return undefined;
  const maia = node === LOCAL_NODE ? "maia" : `maia --node ${node}`;
  return [
    `${maia} session start ${String(sessionId)} --expected-revision ${revision}`,
    `${maia} --json project context show ${seedNoteId} | jq -r .result.result.note.body | ${maia} session turn send --session ${String(sessionId)} --prompt-stdin --wait`,
  ];
};

const resultOf = (move: Move, done: Done) => {
  const { request, session, sourceNode } = move;
  const { archived, kept, recovery, revision, seedNoteId, sessionId } = done;
  const worktree = worktreeOf(session, sourceNode);
  return {
    archived,
    carries: CARRIES,
    next: laterCommands(request.toNode, done),
    recovery,
    seedNoteId,
    source: { node: sourceNode, sessionId: session.id },
    started: !request.noStart,
    target: { node: request.toNode, revision, sessionId },
    worktree: worktree && {
      ...worktree,
      branchRevision: kept?.branchRevision,
      snapshot: kept?.snapshot,
    },
  };
};

const formatPreview = ({
  labels,
  source,
  steps,
  summary,
  target,
  worktree,
}: ReturnType<typeof previewOf>): string =>
  `${fields([
    ["move", `${source.sessionId} on ${source.node} to ${target.node}`],
    ["carries", CARRIES_TEXT],
    ["revision", source.revision],
    ["project", target.projectId],
    ["workspace", target.workspaceId],
    ["summary", `${String(summary.bytes)} bytes (${summary.from})`],
    ["labels", labelCells(labels)],
    [
      "branch",
      worktree && `${worktree.branch} stays on ${worktree.node}, not copied`,
    ],
  ])}${steps.map((step, index) => `${String(index + 1)}. ${step}`).join("\n")}\n`;

/** Where a stopped move stands, in one clause: what the target holds and what the source kept. */
const stoppedAt = ({
  archived,
  source,
  target,
}: ReturnType<typeof resultOf>): string => {
  const { node, sessionId } = target;
  if (sessionId === undefined)
    return `No Session was created on ${node}; the source is unchanged`;
  return archived
    ? `Created ${sessionId} on ${node} and archived the source ${source.sessionId}, but the new Session did not start`
    : `Created ${sessionId} on ${node}, but the source ${source.sessionId} is not archived`;
};

const formatResult = (
  output: ReturnType<typeof resultOf>,
  error?: ProtocolError,
): string => {
  const { next, seedNoteId, source, started, target, worktree } = output;
  if (error !== undefined) return `${stoppedAt(output)}: ${error.message}\n`;
  const { node, sessionId } = target;
  const moved = `Moved ${source.sessionId} on ${source.node} to ${String(sessionId)} on ${node}${started ? "" : " without a first turn"}; the source is archived.\n${fields(
    [
      ["carries", CARRIES_TEXT],
      [
        "branch",
        worktree &&
          `${worktree.branch} stays on ${worktree.node}${worktree.snapshot === "committed" ? ", uncommitted work committed to it" : ""}`,
      ],
    ],
  )}`;
  if (next === undefined) return moved;
  return `${moved}${fields([["seed note", seedNoteId]])}To send it as the first turn, run:\n${next.map((command) => `  ${command}\n`).join("")}The second takes the revision the first prints.\n`;
};

/**
 * What a person can do after a stop: run the move again to finish once it
 * wrote something or may have; with nothing written, retry a refusal the
 * Node may lift and leave the rest.
 */
const retryHint = (done: Done, error: ProtocolError): string => {
  const { archived, recovery, seedNoteId, sessionId } = done;
  if (archived || [recovery, seedNoteId, sessionId].some(Boolean))
    return " Run the same command again to finish.";
  return error.retryable
    ? " Nothing changed; run the same command again to retry."
    : "";
};

const writeOutcome =
  (move: Move) =>
  (response: CliNodeResult<Done>): number => {
    const { context } = move;
    if (!response.ok) return reportError(response.error, context);
    const { error } = response.value;
    const failure = error && {
      ...error,
      message: `${error.message}${retryHint(response.value, error)}`,
    };
    writeSuccess(
      { command: "session.move", result: resultOf(move, response.value) },
      failure === undefined
        ? context
        : { ...context, error: failure, ok: false },
      (output) => formatResult(output.result, failure),
    );
    return failure === undefined ? 0 : exitCodeOf(failure);
  };

const writePreview =
  (context: MoveContext) =>
  (response: CliNodeResult<ReturnType<typeof previewOf>>): number => {
    if (!response.ok) return reportError(response.error, context);
    writeSuccess(
      { command: "session.move.preview", result: response.value },
      context,
      (output) => formatPreview(output.result),
    );
    return 0;
  };

const STALE_PREVIEW =
  "The piped preview is not this move's preview now; pipe the output of the same command with '--json --dry-run'.";

/** The move's preview as a pipe reads it back, so both sides compare as JSON. */
const asPiped = (preview: unknown) =>
  decodeJsonText(
    JSON.stringify(preview),
    () => new CliArgumentError(STALE_PREVIEW),
  );

/**
 * Reads both Nodes, then previews and, once confirmed, creates the new
 * Session and archives the source. Every read precedes the first write, so a
 * refusal leaves both Nodes as they were.
 */
const moveSession = (intent: Intent): MoveEffect => {
  const { context, request } = intent;
  return Effect.gen(function* () {
    const route: Route = { ...intent, commandId: yield* moveCommandId(intent) };
    const move = yield* readMove(route);
    const preview = previewOf(move);
    return yield* runTwoPhase({
      // A piped preview must match the preview the Nodes give now, or nothing applies.
      confirm: (confirming) =>
        Effect.flatMap(asPiped(preview), (current) =>
          isDeepStrictEqual(confirming, current)
            ? Effect.map(applyMove(move), ok)
            : Effect.fail(new CliArgumentError(STALE_PREVIEW)),
        ),
      context,
      mode: request.mode,
      preview: () => Effect.succeed(ok(preview)),
      prompt: { describe: formatPreview, question: "Move this Session?" },
      writeConfirm: writeOutcome(move),
      writePreview: writePreview(context),
    });
  }).pipe(
    Effect.catchTag("MoveStopped", ({ error }) =>
      Effect.sync(() => reportError(error, context)),
    ),
  );
};

/**
 * `maia session move <session-id> --to-node <name> (--project | --workspace)`:
 * starts a new Session on another Node from the last summary and archives
 * this one. The new Session is a fresh start, not a transfer of its history.
 */
export const runSessionMove = (
  tokens: readonly string[],
  context: MoveContext,
): MoveEffect => {
  const request = readRequest(tokens, context);
  const sourceNode = context.node ?? LOCAL_NODE;
  if (request.toNode === sourceNode)
    throw new CliArgumentError(
      "The target is the Session's own Node; name another Node with '--to-node'.",
    );
  if (context.bindNode === undefined)
    throw new CliArgumentError(
      "Moving a Session to another Node is unavailable here.",
    );
  return moveSession({
    context,
    request,
    sourceNode,
    target: context.bindNode(request.toNode),
  });
};
