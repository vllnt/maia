import type { VoicePiRelayConfirmation } from "@maiaos/client-core/single-session";

export type ProposalSource = "text" | "voice";

export type PendingPiMessage = {
  readonly body: string;
  readonly commandId: string;
  readonly confirmation?: VoicePiRelayConfirmation;
  readonly source: ProposalSource;
};

export type VoiceCockpitState = {
  readonly draft: string;
  readonly error?: string;
  readonly notice?: string;
  readonly pending?: PendingPiMessage;
  readonly previewing: boolean;
  readonly relaying: boolean;
};

export type VoiceDockStatusInput = {
  readonly confirmationRequired: boolean;
  readonly listening: boolean;
  readonly realtimeAvailable: boolean;
  readonly realtimeStatus:
    "connected" | "connecting" | "disconnected" | "error";
  readonly starting: boolean;
};

export const projectVoiceDockStatus = (
  input: VoiceDockStatusInput,
):
  | "Confirmation required"
  | "Listening"
  | "Microphone off"
  | "Starting"
  | "Voice unavailable" => {
  if (input.confirmationRequired) return "Confirmation required";
  if (input.starting || input.realtimeStatus === "connecting")
    return "Starting";
  if (input.listening) return "Listening";
  if (!input.realtimeAvailable || input.realtimeStatus === "error")
    return "Voice unavailable";
  return "Microphone off";
};

export type VoiceCockpitAction =
  | {
      readonly commandId: string;
      readonly confirmation: VoicePiRelayConfirmation;
      readonly type: "previewed";
    }
  | { readonly commandId: string; readonly type: "begin-relay" }
  | {
      readonly commandId?: string;
      readonly message: string;
      readonly type: "failed";
    }
  | { readonly draft: string; readonly type: "edit-draft" }
  | { readonly proposal: PendingPiMessage; readonly type: "stage" }
  | { readonly type: "acknowledged" }
  | { readonly type: "cancel" }
  | { readonly type: "reset" };

export const initialVoiceCockpitState: VoiceCockpitState = {
  draft: "",
  previewing: false,
  relaying: false,
};

const stageProposal = (
  state: VoiceCockpitState,
  proposal: PendingPiMessage,
): VoiceCockpitState =>
  state.pending === undefined
    ? {
        ...state,
        draft: proposal.source === "text" ? "" : state.draft,
        error: undefined,
        notice: undefined,
        pending: proposal,
        previewing: true,
      }
    : {
        ...state,
        error:
          "Finish the current confirmation before proposing another message.",
      };

const acknowledgeRelay = (state: VoiceCockpitState): VoiceCockpitState => ({
  ...state,
  error: undefined,
  notice: "Pi acknowledged the message.",
  pending: undefined,
  previewing: false,
  relaying: false,
});

const beginRelay = (
  state: VoiceCockpitState,
  commandId: string,
): VoiceCockpitState =>
  state.pending?.confirmation === undefined ||
  state.pending.commandId !== commandId ||
  state.relaying
    ? state
    : {
        ...state,
        error: undefined,
        notice: undefined,
        pending: state.pending,
        previewing: false,
        relaying: true,
      };

const editDraft = (
  state: VoiceCockpitState,
  draft: string,
): VoiceCockpitState => ({
  ...state,
  draft,
  error: undefined,
  notice: undefined,
});

const failRelay = (
  state: VoiceCockpitState,
  error: string,
  commandId?: string,
): VoiceCockpitState =>
  commandId !== undefined && state.pending?.commandId !== commandId
    ? state
    : {
        ...state,
        error,
        notice: undefined,
        pending: state.pending,
        previewing: commandId === undefined ? state.previewing : false,
        relaying: commandId === undefined ? state.relaying : false,
      };

const acceptPreview = (
  state: VoiceCockpitState,
  commandId: string,
  confirmation: VoicePiRelayConfirmation,
): VoiceCockpitState =>
  state.pending?.commandId === commandId &&
  confirmation.commandId === commandId &&
  confirmation.body === state.pending.body &&
  !state.relaying
    ? {
        ...state,
        error: undefined,
        pending: { ...state.pending, confirmation },
        previewing: false,
      }
    : state;

export const voiceCockpitReducer = (
  state: VoiceCockpitState,
  action: VoiceCockpitAction,
): VoiceCockpitState => {
  switch (action.type) {
    case "acknowledged":
      return acknowledgeRelay(state);
    case "begin-relay":
      return beginRelay(state, action.commandId);
    case "cancel":
      return state.relaying
        ? state
        : {
            ...state,
            error: undefined,
            pending: undefined,
            previewing: false,
          };
    case "edit-draft":
      return editDraft(state, action.draft);
    case "failed":
      return failRelay(state, action.message, action.commandId);
    case "previewed":
      return acceptPreview(state, action.commandId, action.confirmation);
    case "reset":
      return initialVoiceCockpitState;
    case "stage":
      return stageProposal(state, action.proposal);
  }
};
