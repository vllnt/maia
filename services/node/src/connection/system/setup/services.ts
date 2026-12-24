import { createHash } from "node:crypto";

import type {
  ConnectionDetectResult,
  ConnectionExecutor,
  ConnectionSystemConfirmResult,
  ConnectionSystemPreviewResult,
  DetectedExecutor,
  LocalNodeRequestPayload,
  LocalNodeSuccessResult,
} from "@maiaos/protocol";
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type {
  ConnectionDatabaseOperations,
  SystemSetupState,
} from "../../index.js";
import type { UpdateAvailability } from "../availability/index.js";
import type { VendorCliService } from "../vendor-cli/index.js";

type IntegrationRequest = Extract<
  LocalNodeRequestPayload,
  { readonly method: `integration.${string}` }
>;

/** Runs one integration request as `maia integration` does. */
export type SystemIntegration = (
  request: IntegrationRequest,
  envelopeCommandId: string,
) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;

export type SystemSetupServices = {
  /** Newest public vendor versions; absent where the Node reaches no registry. */
  readonly availability?: UpdateAvailability;
  readonly database: ConnectionDatabaseOperations;
  readonly integration: SystemIntegration;
  readonly vendorCli: VendorCliService;
};

export type SetupItem = ConnectionSystemPreviewResult["items"][number];
export type SkipReason = NonNullable<SetupItem["reason"]>;
export type ConfirmedItem = ConnectionSystemConfirmResult["items"][number];
export type IntegrationItem = NonNullable<
  ConnectionSystemPreviewResult["integrations"]
>[number];
type DetectedIntegration = NonNullable<
  ConnectionDetectResult["integrations"]
>[number];
/** An executor setup approves: a vendor CLI, or pi, which signs in elsewhere. */
export type ApprovedExecutor =
  ConnectionExecutor | DetectedIntegration["executor"];
/** Whether setup must approve the installed binary, or cannot on this Node. */
export type Approval = "approve" | "approved" | "unavailable";
export type Detected = {
  readonly approval: Approval;
  readonly item: DetectedExecutor;
  readonly state: SystemSetupState;
};
export type DetectedPi = {
  readonly approval: Approval;
  readonly item: DetectedIntegration;
};

export const sha256 = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

/** A sub-command id derived from the setup command, so a retry replays it. */
export const derivedCommandId = (
  commandId: string,
  executor: ApprovedExecutor,
  step: "approve" | "connection" | "plan",
): string =>
  `setup_${sha256(`${commandId}\u0000${executor}\u0000${step}`).slice(0, 40)}`;

export const unexpectedAnswer = () =>
  makeNodeRuntimeError(
    "internal_error",
    "An integration step answered with an unexpected result.",
  );

/** Parses an integration answer as a typed failure, never a defect. */
export const parsed = <TValue>(
  schema: { readonly parse: (value: unknown) => TValue },
  value: unknown,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.try({ catch: unexpectedAnswer, try: () => schema.parse(value) });
