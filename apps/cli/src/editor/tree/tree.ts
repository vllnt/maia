const editor = () => import("../index.js");

/** Opening a Session's worktree or a Project's folder in an editor on this machine. */
export const EDITOR_TREE = {
  groups: [
    ["editor", "Open a Session's worktree or a Project's folder in an editor."],
  ],
  leaves: [
    [
      "editor list",
      1,
      "editor.list",
      "List the editors this machine's Node can open, the default marked.",
      {
        example: "maia editor list",
        remote: false,
        run: [editor, "runEditorList"],
      },
    ],
    [
      "editor open [<path>[:<line>]] (--session <id> | --project <id>) [--editor <id>] [--command-id <id>]",
      1,
      "editor.open",
      "Open the folder, or one file in it at a line, in a local editor.",
      {
        example: "maia editor open src/app.ts:12 --session session_01",
        remote: false,
        run: [editor, "runEditorOpen"],
      },
    ],
  ],
} as const;
