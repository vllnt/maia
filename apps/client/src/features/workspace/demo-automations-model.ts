import type { WorkspaceScope } from "@maiaos/client-core/workspace-scope";

export type DemoDraft = {
  readonly instruction: string;
  readonly name: string;
  readonly schedule: string;
};
export type DemoAutomation = DemoDraft & {
  readonly status: "Not scheduled" | "Simulated running";
};
export type DemoAutomationsState = {
  readonly entries: readonly {
    readonly automation: DemoAutomation;
    readonly scopeKey: string;
  }[];
  readonly form?: {
    readonly draft: DemoDraft;
    readonly error?: string;
    readonly scopeKey: string;
  };
  readonly success?: string;
};
export type DemoAutomationsAction =
  | {
      readonly field: keyof DemoDraft;
      readonly type: "edit";
      readonly value: string;
    }
  | { readonly scopeKey: string; readonly type: "open" }
  | { readonly scopeKey: string; readonly type: "submit" }
  | { readonly type: "cancel" };
export const demoFieldLimits = {
  instruction: 1000,
  name: 80,
  schedule: 160,
} as const;
export const initialDemoAutomations: DemoAutomationsState = { entries: [] };
export const demoScopeKey = (
  scope: undefined | WorkspaceScope,
  kind: "project" | "workspace",
): string | undefined => {
  if (!scope) return undefined;
  const focus = scope.context.systemPromptInput.focus;
  if (kind === "workspace") return JSON.stringify([kind, scope.workspace.id]);
  if (
    !focus ||
    !scope.context.systemPromptInput.members.some(
      (member) =>
        member.projectId === focus.projectId &&
        member.repositoryId === focus.repositoryId,
    )
  )
    return undefined;
  return JSON.stringify([kind, scope.workspace.id, focus.projectId]);
};
export const demoAutomationRows = (
  state: DemoAutomationsState,
  scopeKey: string,
): readonly DemoAutomation[] => [
  {
    instruction: "Summarize recent activity and suggest a next step.",
    name: scopeKey.startsWith('["workspace",')
      ? "Workspace morning brief"
      : "Project progress brief",
    schedule: "Weekdays at 9 am",
    status: "Simulated running",
  },
  ...state.entries
    .filter((entry) => entry.scopeKey === scopeKey)
    .map((entry) => entry.automation),
];
export function reduceDemoAutomations(
  state: DemoAutomationsState,
  action: DemoAutomationsAction,
): DemoAutomationsState {
  if (action.type === "cancel") return { entries: state.entries };
  if (action.type === "open")
    return {
      entries: state.entries,
      form: {
        draft: { instruction: "", name: "", schedule: "" },
        scopeKey: action.scopeKey,
      },
    };
  const form = state.form;
  if (!form) return state;
  if (action.type === "edit")
    return {
      ...state,
      form: {
        ...form,
        draft: {
          ...form.draft,
          [action.field]: action.value.slice(0, demoFieldLimits[action.field]),
        },
        error: undefined,
      },
    };
  return submitDemo(state, form, action.scopeKey);
}

const normalizeDraft = (draft: DemoDraft): DemoDraft => ({
  instruction: draft.instruction.trim(),
  name: draft.name.trim(),
  schedule: draft.schedule.trim(),
});

const demoLimitReached = (
  state: DemoAutomationsState,
  scopeKey: string,
): boolean =>
  state.entries.length >= 40 ||
  state.entries.filter((entry) => entry.scopeKey === scopeKey).length >= 10;

function submitDemo(
  state: DemoAutomationsState,
  form: NonNullable<DemoAutomationsState["form"]>,
  scopeKey: string,
): DemoAutomationsState {
  if (form.scopeKey !== scopeKey) return { entries: state.entries };
  const draft = normalizeDraft(form.draft);
  if (!draft.name || !draft.instruction || !draft.schedule)
    return { ...state, form: { ...form, error: "Complete all three fields." } };
  if (demoLimitReached(state, scopeKey))
    return {
      ...state,
      form: {
        ...form,
        error: "Demo limit reached. Reload to clear local entries.",
      },
    };
  return {
    entries: [
      ...state.entries,
      {
        automation: { ...draft, status: "Not scheduled" },
        scopeKey,
      },
    ],
    success: scopeKey,
  };
}
