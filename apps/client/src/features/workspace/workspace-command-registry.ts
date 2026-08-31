import type { WorkspaceAction, WorkspaceState } from "./workspace-model";

export const maximumWorkspaceCommands = 32;
export const maximumCommandQueryLength = 120;

export type WorkspaceCommand = {
  createAction: (state: WorkspaceState) => WorkspaceAction;
  detail: string;
  group: "Layout" | "Terminal";
  id: string;
  keywords: readonly string[];
  label: string;
  shortcut?: string;
};

export function defineWorkspaceCommands(
  commands: readonly WorkspaceCommand[],
): readonly WorkspaceCommand[] {
  if (commands.length > maximumWorkspaceCommands) {
    throw new Error(
      `Workspace command registry exceeds ${String(maximumWorkspaceCommands)} items.`,
    );
  }
  const ids = new Set(commands.map((command) => command.id));
  if (ids.size !== commands.length) {
    throw new Error("Workspace command IDs must be unique.");
  }
  return commands;
}

export const workspaceCommands = defineWorkspaceCommands([
  {
    createAction: (state) => ({
      paneId: state.activePaneId,
      type: "create-terminal-tab",
    }),
    detail: "Create another bounded terminal tab in the active pane",
    group: "Terminal",
    id: "new-terminal",
    keywords: ["add", "console", "create", "new", "shell", "tab"],
    label: "New terminal",
    shortcut: "⌘T",
  },
  terminalSplitCommand({
    direction: "right",
    id: "new-terminal-split-right",
    keywords: ["columns", "console", "horizontal", "pane", "shell"],
    label: "New terminal split right",
  }),
  terminalSplitCommand({
    direction: "down",
    id: "new-terminal-split-down",
    keywords: ["console", "pane", "rows", "shell", "vertical"],
    label: "New terminal split below",
  }),
  {
    createAction: (state) => ({
      paneId: state.activePaneId,
      type: "toggle-maximized-pane",
    }),
    detail: "Toggle focus mode for the active pane",
    group: "Layout",
    id: "toggle-active-pane-maximized",
    keywords: ["focus", "fullscreen", "layout", "pane"],
    label: "Toggle active pane focus",
  },
]);

export function searchWorkspaceCommands(
  commands: readonly WorkspaceCommand[],
  query: string,
) {
  const normalizedQuery = normalizeSearchText(
    query.slice(0, maximumCommandQueryLength),
  );
  if (normalizedQuery.length === 0) return commands;
  const terms = normalizedQuery.split(" ");
  return commands.filter((command) => {
    const searchText = normalizeSearchText(
      [command.label, command.detail, command.group, ...command.keywords].join(
        " ",
      ),
    );
    return terms.every((term) => searchText.includes(term));
  });
}

function terminalSplitCommand(
  input: Pick<WorkspaceCommand, "id" | "keywords" | "label"> & {
    direction: "down" | "right";
  },
): WorkspaceCommand {
  return {
    createAction: (state) => ({
      direction: input.direction,
      paneId: state.activePaneId,
      type: "create-terminal-split",
    }),
    detail: `${input.label} from the active pane`,
    group: "Layout",
    id: input.id,
    keywords: input.keywords,
    label: input.label,
  };
}

function normalizeSearchText(value: string) {
  return value.trim().toLocaleLowerCase().replaceAll(/\s+/gu, " ");
}
