"use client";

import { cn } from "@vllnt/ui";

import { FOCUS_RING, HomeSection, META_TEXT, PAD_X } from "../../dock";
import { useOpenInEditor } from "../../editor";

import type { SessionTabRead } from "./slot";

export const Worktree = ({
  node,
  path,
  read: { copyPath, openEditor },
  sessionId,
}: {
  readonly node: string;
  readonly path: string;
  readonly read: SessionTabRead;
  readonly sessionId: string;
}) => {
  const editor = useOpenInEditor(openEditor ? sessionId : undefined);
  return (
    <HomeSection title="Worktree">
      <div className={cn(META_TEXT, PAD_X)}>
        <p className="break-all select-all">{path}</p>
        {node ? <p>{node}</p> : null}
        <div className="flex flex-wrap items-center gap-x-3">
          {editor ? (
            <button
              className={cn(FOCUS_RING, "min-h-11 hover:underline md:min-h-7")}
              onClick={() => {
                editor.open();
              }}
              type="button"
            >
              Open in editor
            </button>
          ) : null}
          {copyPath ? (
            <button
              className={cn(FOCUS_RING, "min-h-11 hover:underline md:min-h-7")}
              disabled={copyPath.running}
              onClick={() => {
                copyPath.run(path);
              }}
              type="button"
            >
              Copy path
            </button>
          ) : null}
        </div>
        <p aria-live="polite">{copyPath?.feedback}</p>
        <p aria-live="polite">{editor?.failure}</p>
      </div>
    </HomeSection>
  );
};
