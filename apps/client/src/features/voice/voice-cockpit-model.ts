export type ProposalSource = "text" | "voice";

export type PendingPiMessage = {
  readonly body: string;
  readonly commandId?: string;
  readonly sessionId?: string;
  readonly source: ProposalSource;
};

export type VoiceCockpitState = {
  readonly draft: string;
  readonly error?: string;
  readonly notice?: string;
  readonly pending?: PendingPiMessage;
  readonly relaying: boolean;
};

export type VoiceCockpitAction =
  | { readonly commandId: string; readonly type: "begin-relay" }
  | { readonly draft: string; readonly type: "edit-draft" }
  | {
      readonly message: string;
      readonly sessionId?: string;
      readonly type: "failed";
    }
  | { readonly proposal: PendingPiMessage; readonly type: "stage" }
  | { readonly type: "acknowledged" }
  | { readonly type: "cancel" }
  | { readonly type: "reset" };

export const initialVoiceCockpitState: VoiceCockpitState = {
  draft: "",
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
  relaying: false,
});

const beginRelay = (
  state: VoiceCockpitState,
  commandId: string,
): VoiceCockpitState =>
  state.pending === undefined || state.relaying
    ? state
    : {
        ...state,
        error: undefined,
        notice: undefined,
        pending: { ...state.pending, commandId },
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
  sessionId?: string,
): VoiceCockpitState => ({
  ...state,
  error,
  notice: undefined,
  pending:
    state.pending === undefined || sessionId === undefined
      ? state.pending
      : { ...state.pending, sessionId },
  relaying: false,
});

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
        : { ...state, error: undefined, pending: undefined };
    case "edit-draft":
      return editDraft(state, action.draft);
    case "failed":
      return failRelay(state, action.message, action.sessionId);
    case "reset":
      return initialVoiceCockpitState;
    case "stage":
      return stageProposal(state, action.proposal);
  }
};
