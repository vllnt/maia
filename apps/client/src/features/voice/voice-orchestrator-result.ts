import type {
  VoiceOrchestratorCallResult,
  VoicePiRelayConfirmation,
  VoicePiRelayRecoveryRegistry,
} from "@maiaos/client-core/single-session";
import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";

import type { VoiceCockpitAction } from "./voice-cockpit-model";

type VoiceOrchestratorResultInput = {
  readonly admission: { readonly tryAdmit: (commandId: string) => boolean };
  readonly dispatch: (action: VoiceCockpitAction) => void;
  readonly recoveries: VoicePiRelayRecoveryRegistry;
  readonly result: VoiceOrchestratorCallResult;
  readonly scope?: WorkspaceScope;
};

const confirmationMatchesScope = (
  confirmation: NonNullable<
    VoiceOrchestratorCallResult["interaction"]
  >["confirmation"],
  scope: WorkspaceScope,
): boolean =>
  confirmation.workspaceId === scope.workspace.id &&
  confirmation.workspaceRevision === scope.workspace.revision &&
  confirmation.contextRevision === scope.context.contextRevision;

const relayConfirmation = (
  interaction: NonNullable<VoiceOrchestratorCallResult["interaction"]>,
): VoicePiRelayConfirmation => ({
  body: interaction.body,
  commandId: interaction.confirmation.commandId,
  expectedContextRevision: interaction.confirmation.contextRevision,
  expectedWorkspaceRevision: interaction.confirmation.workspaceRevision,
  expiresAt: interaction.confirmation.expiresAt,
  proof: interaction.confirmation.proof,
  sessionId: interaction.confirmation.sessionId,
  workspaceId: interaction.confirmation.workspaceId,
});

const dispatchConfirmation = (
  input: VoiceOrchestratorResultInput,
  interaction: NonNullable<VoiceOrchestratorCallResult["interaction"]>,
): void => {
  const confirmation = relayConfirmation(interaction);
  input.dispatch({
    proposal: {
      body: interaction.body,
      commandId: confirmation.commandId,
      source: "voice",
    },
    type: "stage",
  });
  input.dispatch({
    commandId: confirmation.commandId,
    confirmation,
    type: "previewed",
  });
};

export const stageVoiceOrchestratorResult = (
  input: VoiceOrchestratorResultInput,
): boolean => {
  if (input.result.modelResult.status === "rejected") {
    input.dispatch({
      message: input.result.modelResult.error.message,
      type: "failed",
    });
    return false;
  }
  const interaction = input.result.interaction;
  const scope = input.scope;
  if (interaction?.kind !== "confirmation-required") return false;
  if (
    scope === undefined ||
    !confirmationMatchesScope(interaction.confirmation, scope) ||
    input.recoveries.get(scope).record !== undefined ||
    !input.admission.tryAdmit(interaction.confirmation.commandId)
  ) {
    input.dispatch({
      message: "The Maia Node voice confirmation is stale or busy.",
      type: "failed",
    });
    return false;
  }
  dispatchConfirmation(input, interaction);
  return true;
};
