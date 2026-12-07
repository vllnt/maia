"use client";

import { cn } from "@vllnt/ui";
import { Effect } from "effect";

import {
  browserClipboard,
  copyText,
  useCommand,
  useConnectedPage,
} from "../../host";
import { FOCUS_RING, HomeSection, META_TEXT, PAD_X } from "../dock";

const copyWorktreePath = (path: string) =>
  copyText(path).pipe(
    Effect.provide(browserClipboard),
    Effect.mapError(() => ({
      text: "The clipboard refused the copy. Select the path to copy it.",
    })),
  );

export const Worktree = ({
  node,
  path,
  sessionId,
}: {
  readonly node: string;
  readonly path: string;
  readonly sessionId: string;
}) => {
  const open = useConnectedPage()?.openEditor;
  const editor = useCommand();
  const clipboard = useCommand();
  return (
    <HomeSection title="Worktree">
      <div className={cn(META_TEXT, PAD_X)}>
        <p className="break-all select-all">{path}</p>
        {node ? <p>{node}</p> : null}
        <div className="flex flex-wrap items-center gap-x-3">
          {open ? (
            <button
              className={cn(FOCUS_RING, "min-h-11 hover:underline md:min-h-7")}
              disabled={editor.state.status === "running"}
              onClick={() => {
                editor.run(open(sessionId));
              }}
              type="button"
            >
              Open in editor
            </button>
          ) : null}
          <button
            className={cn(FOCUS_RING, "min-h-11 hover:underline md:min-h-7")}
            disabled={clipboard.state.status === "running"}
            onClick={() => {
              clipboard.run(copyWorktreePath(path));
            }}
            type="button"
          >
            Copy path
          </button>
        </div>
        <p aria-live="polite">
          {clipboard.state.status === "done" ? "Path copied." : null}
          {clipboard.state.status === "failed" ? clipboard.state.text : null}
        </p>
        <p aria-live="polite">
          {editor.state.status === "done" ? "Editor opened." : null}
          {editor.state.status === "failed" ? editor.state.text : null}
        </p>
      </div>
    </HomeSection>
  );
};
