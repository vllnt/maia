import {
  type LocalNodeClient,
  MAX_TURN_INPUT_BYTES,
  type TurnSteerConfirmResult,
  type TurnSteerPreviewResult,
} from "@maiaos/sdk";

import type {
  PreviewConfirmRun,
  PreviewConfirmState,
} from "../../../../command/index.js";

export type SteerPreview = TurnSteerPreviewResult;

export type Steered = TurnSteerConfirmResult;

export type SteerState = PreviewConfirmState<SteerPreview, Steered>;

export type FailedState = Extract<SteerState, { readonly status: "failed" }>;

/** What a person gives to steer: the words, the running turn and the Session revision the screen read. */
export type SteerDraft = {
  readonly sessionRevision: string;
  readonly text: string;
  readonly turnId: string;
};

/**
 * The two requests of a steer, on the SDK's typed methods: the preview of a draft,
 * then the confirmation that sends back what the preview bound (its input,
 * digest, proof and expiry) under the same command ID.
 */
export const steerRun = (
  client: LocalNodeClient,
): PreviewConfirmRun<SteerDraft, SteerPreview, Steered> => ({
  confirm: (_draft, preview, { commandId, options }) =>
    client.confirmTurnSteer(
      {
        commandId,
        expectedRevision: preview.expectedRevision,
        input: preview.input,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
        turnId: preview.turnId,
        validUntil: preview.validUntil,
      },
      options,
    ),
  preview: ({ sessionRevision, text, turnId }, { commandId, options }) =>
    client.previewTurnSteer(
      {
        commandId,
        expectedRevision: sessionRevision,
        input: { text, type: "text" },
        turnId,
      },
      options,
    ),
});

/** Why the Node would refuse this steer text, in the person's words, or `undefined` when it takes it. */
export const steerProblem = (text: string): string | undefined => {
  if (text.trim() === "") return "Enter what to tell the running turn.";
  const bytes = new TextEncoder().encode(text).byteLength;
  return bytes > MAX_TURN_INPUT_BYTES
    ? `The steer is ${String(bytes)} bytes. The limit is ${String(MAX_TURN_INPUT_BYTES)}.`
    : undefined;
};

/**
 * The turn a steer is for: the turn that runs now while the command is idle,
 * and the turn the command started for after that, so a preview, a
 * confirmation in flight or an outcome stays on screen when its turn ends or
 * another one starts, until the person closes it and the command is idle again.
 */
export const steerTurn = (
  state: SteerState,
  running: string | undefined,
  started: string | undefined,
): string | undefined => (state.status === "idle" ? running : started);
