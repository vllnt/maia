export type ProposalSource = "text" | "voice";

export type PendingPiMessage = {
  readonly body: string;
  readonly source: ProposalSource;
};

export type VoiceCockpitState = {
  readonly draft: string;
  readonly error?: string;
  readonly pending?: PendingPiMessage;
};

export type VoiceCockpitAction =
  | { readonly draft: string; readonly type: "edit-draft" }
  | { readonly message: string; readonly type: "failed" }
  | { readonly proposal: PendingPiMessage; readonly type: "stage" }
  | { readonly type: "cancel" }
  | { readonly type: "reset" };

export const initialVoiceCockpitState: VoiceCockpitState = { draft: "" };

const stageProposal = (
  state: VoiceCockpitState,
  proposal: PendingPiMessage,
): VoiceCockpitState =>
  state.pending === undefined
    ? {
        ...state,
        draft: proposal.source === "text" ? "" : state.draft,
        error: undefined,
        pending: proposal,
      }
    : {
        ...state,
        error:
          "Finish the current confirmation before proposing another message.",
      };

export const voiceCockpitReducer = (
  state: VoiceCockpitState,
  action: VoiceCockpitAction,
): VoiceCockpitState => {
  switch (action.type) {
    case "cancel":
      return { ...state, error: undefined, pending: undefined };
    case "edit-draft":
      return { ...state, draft: action.draft, error: undefined };
    case "failed":
      return { ...state, error: action.message };
    case "reset":
      return initialVoiceCockpitState;
    case "stage":
      return stageProposal(state, action.proposal);
  }
};
