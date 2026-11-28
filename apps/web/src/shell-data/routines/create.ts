"use client";

import { useRef } from "react";

import type {
  RoutineCreateConfirmResult,
  RoutineCreatePreviewParameters,
  RoutineCreatePreviewResult,
} from "@maiaos/sdk";
import { Clock, Effect } from "effect";

import { type WriteFailure, writeNode } from "../../connection";
import { useFlow } from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import {
  createRefusalOf,
  draftProblemOf,
  instantOf,
  type RoutineCreateRequest,
  type RoutineDraft,
  scheduleWordsOf,
  useRoutineBoard,
  wholeOf,
} from "../../preview-shell/routines";
import type { Review } from "../../preview-shell/skills";

import { scheduleOf } from "..";

/** What the Node creates from a draft: everything but the command's ID. */
export type CreateInput = Omit<RoutineCreatePreviewParameters, "commandId">;

const scheduleFrom = (
  draft: RoutineDraft,
  now: number,
): CreateInput["schedule"] => {
  switch (draft.scheduleKind) {
    case "cron":
      return {
        expression: draft.cron.trim(),
        timezone: draft.timezone.trim() === "" ? "UTC" : draft.timezone.trim(),
      };
    case "interval":
      return {
        everyMinutes: wholeOf(draft.everyMinutes) ?? 0,
        startsAt: instantOf(draft.startsAt) ?? new Date(now).toISOString(),
      };
    case "once":
      return { at: instantOf(draft.at) ?? "" };
    case "event":
      return { event: draft.event.trim() };
  }
};

const templateFrom = (
  draft: RoutineDraft & {
    readonly runner: NonNullable<RoutineDraft["runner"]>;
  },
): CreateInput["template"] => {
  const base = { projectId: draft.projectId, prompt: draft.prompt.trim() };
  if (draft.runner.kind === "executor")
    return { ...base, executor: draft.runner.executor };
  return {
    ...base,
    agentId: draft.runner.agentId,
    ...(draft.mode === "continue" ? { mode: "continue" } : {}),
  };
};

/** A precheck for a time schedule; none for an empty command or an event schedule. */
const precheckFrom = (draft: RoutineDraft) => {
  const command = draft.precheck.trim().split(/\s+/u).filter(Boolean);
  return command.length === 0 || draft.scheduleKind === "event"
    ? {}
    : {
        precheck: {
          command,
          timeoutSeconds: wholeOf(draft.precheckSeconds) ?? 0,
        },
      };
};

/**
 * The Node's create input from what the person typed, at the clock `now`
 * (an interval with no start starts then), or what still blocks it. The
 * fields the person left unset stay out; the Node checks the schedule, the
 * Agent and the Project's Routine limit itself.
 */
export const createInputOf = (
  draft: RoutineDraft,
  now: number,
):
  | { readonly input: CreateInput; readonly ok: true }
  | { readonly ok: false; readonly problem: string } => {
  const problem = draftProblemOf(draft);
  if (problem !== undefined || draft.runner === undefined)
    return { ok: false, problem: problem ?? "Pick who runs each fire." };
  return {
    input: {
      name: draft.name.trim(),
      ...(draft.paused ? { paused: true } : {}),
      ...precheckFrom(draft),
      schedule: scheduleFrom(draft, now),
      template: templateFrom({ ...draft, runner: draft.runner }),
    },
    ok: true,
  };
};

/** A refusal of a create in plain words, the Node's own folded under them. */
const plainer = (failure: WriteFailure): WriteFailure => ({
  ...failure,
  ...createRefusalOf(failure),
});

/** Asks the Node what it would create (`routine.create.preview`); the Node creates nothing yet. */
export const previewCreate = (draft: RoutineDraft) =>
  Effect.gen(function* () {
    const built = createInputOf(draft, yield* Clock.currentTimeMillis);
    if (!built.ok)
      return yield* Effect.fail<WriteFailure>({ text: built.problem });
    return yield* writeNode<RoutineCreatePreviewResult>(
      (client, { commandId, options }) =>
        client.previewRoutineCreate({ ...built.input, commandId }, options),
    ).pipe(Effect.mapError(plainer));
  });

/** Confirms the previewed create under the preview's command ID, so a retry gets the same receipt (`routine.create.confirm`). */
export const confirmCreate = (preview: RoutineCreatePreviewResult) =>
  writeNode<RoutineCreateConfirmResult>(
    (client, { commandId, options }) =>
      client.confirmRoutineCreate(
        {
          commandId,
          inputDigest: preview.inputDigest,
          name: preview.name,
          ...(preview.paused === undefined ? {} : { paused: preview.paused }),
          ...(preview.precheck === undefined
            ? {}
            : { precheck: preview.precheck }),
          proof: preview.proof,
          schedule: preview.schedule,
          template: preview.template,
        },
        options,
      ),
    preview.commandId,
  ).pipe(Effect.mapError(plainer));

/** An instant as the Routine views write one: `2026-11-28 09:00 UTC`. */
const instantWords = (iso: string) =>
  `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

const CONFIRM_LAST = "Nothing is created until you confirm.";

/** What a person confirms for a new Routine, in the Node's preview's words, with its next fires. */
export const createReview = (
  preview: RoutineCreatePreviewResult,
  labels?: RoutineCreateRequest["labels"],
): Review => {
  const where = labels === undefined ? "" : ` in ${labels.project}`;
  const who = labels === undefined ? "" : ` runs ${labels.runner}${where},`;
  const fires =
    preview.nextFires.length === 0
      ? ""
      : ` Next ${preview.nextFires.length === 1 ? "fire" : "fires"}: ${preview.nextFires.map(instantWords).join(", ")}.`;
  const paused =
    preview.paused === true
      ? " It starts paused: it fires after a resume."
      : "";
  return {
    confirm: "Create Routine",
    description: `"${preview.name}"${who} ${scheduleWordsOf(scheduleOf(preview.schedule))}.${fires}${paused} ${CONFIRM_LAST}`,
    title: `Create ${preview.name}?`,
  };
};

/** The Node's receipt for a created Routine, in words. */
export const createReceipt = (
  result: Pick<RoutineCreateConfirmResult, "delivery"> & {
    readonly receipt: Pick<RoutineCreateConfirmResult["receipt"], "receiptId">;
    readonly routine: Pick<
      RoutineCreateConfirmResult["routine"],
      "name" | "state"
    >;
  },
): string => {
  const words = `${result.routine.name} is created${result.routine.state === "paused" ? ", paused" : ""}. Receipt ${result.receipt.receiptId}.`;
  return result.delivery === "duplicate" ? `Already done: ${words}` : words;
};

const NOTHING_ASKED: WriteFailure = { text: "Nothing to create yet." };

/**
 * A New Routine through the Node: its preview, the person's confirmation,
 * then the receipt; the Routines read again and the new Routine opens.
 */
export const useLiveRoutineCreate = (): ChangeFlow<RoutineCreateRequest> => {
  const request = useRef<RoutineCreateRequest | undefined>(undefined);
  const { refresh } = useRoutineBoard();
  const flow = useFlow({
    confirm: confirmCreate,
    onDone: (result) => {
      refresh();
      request.current?.open({
        projectId: result.routine.template.projectId,
        receiptId: result.receipt.receiptId,
        routineId: result.routine.id,
      });
    },
    preview: () =>
      request.current === undefined
        ? Effect.fail(NOTHING_ASKED)
        : previewCreate(request.current.draft),
    receipt: createReceipt,
    review: (preview) => createReview(preview, request.current?.labels),
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
