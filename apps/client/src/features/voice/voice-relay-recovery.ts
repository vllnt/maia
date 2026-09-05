import {
  type SingleSessionPlatform,
  type VoicePiRelayConfirmation,
  VoicePiRelayError,
  type VoicePiRelayRecoveryRecord,
  type VoicePiRelayRecoveryRegistry,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";
import { Cause, Effect, Exit } from "effect";
import type { RefObject } from "react";

import type {
  VoiceCockpitAction,
  VoiceCockpitState,
} from "./voice-cockpit-model";

export type VoiceRelayAttempt = Pick<RefObject<string | undefined>, "current">;

export type VoiceRelayScopeGuard = {
  readonly capture: () => symbol;
  readonly isCurrent: (token: symbol) => boolean;
};

type VoiceRelayProposal = {
  readonly admission: {
    readonly release: (commandId: string) => void;
  };
  readonly dispatch: (action: VoiceCockpitAction) => void;
  readonly state: VoiceCockpitState;
};

export type VoiceRelayLifecycleInput = {
  readonly platform: Pick<
    SingleSessionPlatform,
    "piRelay" | "sessionAvailability"
  >;
  readonly proposal: VoiceRelayProposal;
  readonly recoveries: VoicePiRelayRecoveryRegistry;
  readonly scope?: WorkspaceScope;
  readonly scopeGuard: VoiceRelayScopeGuard;
};

type RelaySettlementInput = VoiceRelayLifecycleInput & {
  readonly confirmation: VoicePiRelayConfirmation;
  readonly recoveryScope: WorkspaceScope;
  readonly relayAttempt: VoiceRelayAttempt;
  readonly scopeToken: symbol;
};

export type RestoreVoiceRelayRecoveryInput = VoiceRelayLifecycleInput & {
  readonly record: VoicePiRelayRecoveryRecord;
  readonly recoveryScope: WorkspaceScope;
  readonly scopeToken: symbol;
};

export type VoiceRelayRecoveryState =
  | "acknowledged"
  | "dispatching"
  | "expired"
  | "outcome-unknown"
  | "prepared"
  | "previewed";

export const publicVoiceRelayError = (error: unknown): string => {
  if (error instanceof VoicePiRelayError) {
    switch (error.reason) {
      case "cancelled":
        return "The Pi relay was cancelled before delivery.";
      case "denied":
        return "The Pi relay request was denied.";
      case "outcome_unknown":
        return "Pi delivery is uncertain. Confirm again only to reconcile this exact message.";
      case "protocol_rejected":
        return "The Pi relay response was rejected.";
      case "stale":
        return "Workspace authority changed. Review the message again.";
      case "offline":
      case "unavailable":
        return "The authenticated Pi relay is unavailable.";
    }
  }
  return "The confirmed Pi relay request failed.";
};

const handleRelayFailure = (
  input: RelaySettlementInput,
  error: unknown,
): void => {
  if (
    error instanceof VoicePiRelayError &&
    (error.reason === "cancelled" || error.reason === "stale")
  )
    input.recoveries.remove(input.recoveryScope, input.confirmation.commandId);
  if (input.scopeGuard.isCurrent(input.scopeToken))
    input.proposal.dispatch({
      commandId: input.confirmation.commandId,
      message: publicVoiceRelayError(error),
      type: "failed",
    });
};

const handleRelaySuccess = (input: RelaySettlementInput): void => {
  input.recoveries.remove(input.recoveryScope, input.confirmation.commandId);
  if (!input.scopeGuard.isCurrent(input.scopeToken)) return;
  input.proposal.admission.release(input.confirmation.commandId);
  input.proposal.dispatch({ type: "acknowledged" });
};

const settleVoiceRelay = (input: RelaySettlementInput): Effect.Effect<void> =>
  input.platform.piRelay.relay(input.confirmation).pipe(
    Effect.exit,
    Effect.flatMap((exit) =>
      Effect.sync(() => {
        if (Exit.isSuccess(exit)) handleRelaySuccess(input);
        else handleRelayFailure(input, Cause.squash(exit.cause));
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (input.relayAttempt.current === input.confirmation.commandId)
          input.relayAttempt.current = undefined;
      }),
    ),
  );

const relayAdmission = (
  input: VoiceRelayLifecycleInput,
  relayAttempt: VoiceRelayAttempt,
): undefined | VoicePiRelayRecoveryRecord => {
  const pending = input.proposal.state.pending;
  return pending?.confirmation === undefined ||
    input.proposal.state.relaying ||
    relayAttempt.current !== undefined ||
    input.scope === undefined ||
    input.platform.sessionAvailability !== "desktop-local"
    ? undefined
    : { confirmation: pending.confirmation, source: pending.source };
};

export const confirmVoiceRelay = (
  input: VoiceRelayLifecycleInput,
  relayAttempt: VoiceRelayAttempt,
): Effect.Effect<void> => {
  const admission = relayAdmission(input, relayAttempt);
  if (admission === undefined || input.scope === undefined) return Effect.void;
  const { confirmation } = admission;
  if (!input.recoveries.put(input.scope, admission)) {
    input.proposal.dispatch({
      commandId: confirmation.commandId,
      message: "Pi relay recovery capacity is exhausted.",
      type: "failed",
    });
    return Effect.void;
  }
  relayAttempt.current = confirmation.commandId;
  input.proposal.dispatch({
    commandId: confirmation.commandId,
    type: "begin-relay",
  });
  return settleVoiceRelay({
    ...input,
    confirmation,
    recoveryScope: input.scope,
    relayAttempt,
    scopeToken: input.scopeGuard.capture(),
  });
};

const restoreRecoveryProposal = (
  input: RestoreVoiceRelayRecoveryInput,
): void => {
  const { confirmation, source } = input.record;
  input.proposal.dispatch({
    proposal: {
      body: confirmation.body,
      commandId: confirmation.commandId,
      source,
    },
    type: "stage",
  });
};

const restoreConfirmedRecovery = (
  input: RestoreVoiceRelayRecoveryInput,
): void => {
  restoreRecoveryProposal(input);
  input.proposal.dispatch({
    commandId: input.record.confirmation.commandId,
    confirmation: input.record.confirmation,
    type: "previewed",
  });
};

const recoveredFailureMessage = (state: VoiceRelayRecoveryState): string =>
  state === "outcome-unknown" || state === "dispatching"
    ? "Pi delivery is uncertain. This exact message will not be replayed. Cancel to dismiss it before proposing another message."
    : "The relay preview expired. Cancel this message before proposing another.";

const restoreRecovery = (
  input: RestoreVoiceRelayRecoveryInput,
  state: VoiceRelayRecoveryState,
): void => {
  if (!input.scopeGuard.isCurrent(input.scopeToken)) return;
  if (state === "acknowledged") {
    input.proposal.admission.release(input.record.confirmation.commandId);
    input.recoveries.remove(
      input.recoveryScope,
      input.record.confirmation.commandId,
    );
    input.proposal.dispatch({ type: "acknowledged" });
    return;
  }
  // Reconciliation restores review state without dispatch. A provably
  // undispatched command regains confirmation; terminal states remain disabled.
  if (state === "prepared" || state === "previewed") {
    restoreConfirmedRecovery(input);
    return;
  }
  restoreRecoveryProposal(input);
  input.proposal.dispatch({
    commandId: input.record.confirmation.commandId,
    message: recoveredFailureMessage(state),
    type: "failed",
  });
};

const restoreReconciliationFailure = (
  input: RestoreVoiceRelayRecoveryInput,
  error: unknown,
): void => {
  if (!input.scopeGuard.isCurrent(input.scopeToken)) return;
  restoreRecoveryProposal(input);
  input.proposal.dispatch({
    commandId: input.record.confirmation.commandId,
    message: publicVoiceRelayError(error),
    type: "failed",
  });
};

export const reconcileVoiceRelayRecovery = (
  input: RestoreVoiceRelayRecoveryInput,
): Effect.Effect<void> =>
  input.platform.piRelay.reconcile(input.record.confirmation.commandId).pipe(
    Effect.exit,
    Effect.flatMap((exit) =>
      Effect.sync(() => {
        if (Exit.isSuccess(exit)) restoreRecovery(input, exit.value.state);
        else restoreReconciliationFailure(input, Cause.squash(exit.cause));
      }),
    ),
  );

export const dismissPendingVoiceRelay = (
  input: VoiceRelayLifecycleInput,
  relayAttempt: VoiceRelayAttempt,
): void => {
  const commandId = input.proposal.state.pending?.commandId;
  if (
    relayAttempt.current !== undefined ||
    input.proposal.state.relaying ||
    commandId === undefined
  )
    return;
  if (input.scope !== undefined)
    input.recoveries.remove(input.scope, commandId);
  input.proposal.admission.release(commandId);
  input.proposal.dispatch({ type: "cancel" });
};
