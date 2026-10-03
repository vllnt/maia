/**
 * What the draft still needs before Preview, in one line beside the
 * disabled button; `undefined` when nothing in the draft blocks it. A Node
 * that went away says so in its own alert.
 */
export const previewHint = (
  available: boolean,
  mode: "bulk" | "single",
  draft: { readonly projectId?: string; readonly text: string },
): string | undefined => {
  if (!available) return undefined;
  if (draft.projectId === undefined) return "Choose a Project to preview.";
  return mode === "bulk" && draft.text.trim() === ""
    ? "Write one task per line to preview."
    : undefined;
};
