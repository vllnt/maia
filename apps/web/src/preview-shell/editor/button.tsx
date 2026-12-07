"use client";

import {
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@vllnt/ui";
import { ChevronDown, SquareArrowOutUpRight } from "lucide-react";

import type { EditorChoices } from "../frame";

import { type OpenInEditor, useOpenInEditor } from "./open";

const ICON =
  "grid h-7 place-items-center text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-row-hover))] hover:text-[oklch(var(--shell-text-primary))]";
const ITEM =
  "h-8 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
const NOTE =
  "px-2 py-1.5 text-[length:var(--shell-fs-row)] text-muted-foreground";

/** The picker's rows: each editor the Node can open, or why there is none to pick. */
const EditorRows = ({
  choices,
  onPick,
}: {
  readonly choices?: EditorChoices;
  readonly onPick: (editorId: string) => void;
}) => {
  if (choices === undefined)
    return <p className={NOTE}>Reading the editors…</p>;
  if (choices.status === "failed")
    return <p className={NOTE}>{choices.text}</p>;
  if (choices.editors.length === 0)
    return (
      <p className={NOTE}>
        No editor on the Node&apos;s machine. Set editor_command in config.toml.
      </p>
    );
  return choices.editors.map(({ id, label }) => (
    <DropdownMenuItem
      className={ITEM}
      key={id}
      onSelect={() => {
        onPick(id);
      }}
    >
      {label}
      {id === choices.defaultEditorId ? (
        <span className="ml-auto text-muted-foreground">default</span>
      ) : null}
    </DropdownMenuItem>
  ));
};

/** The button that opens the worktree in the editor picked last, and the picker beside it. */
const Controls = ({ editor }: { readonly editor: OpenInEditor }) => (
  <span className="inline-flex shrink-0 items-center rounded-[var(--radius-control)]">
    <button
      aria-label="Open in editor"
      className={cn(ICON, "w-7 rounded-l-[var(--radius-control)]")}
      data-open-in-editor=""
      onClick={() => {
        editor.open();
      }}
      title="Open in editor"
      type="button"
    >
      <SquareArrowOutUpRight
        aria-hidden="true"
        className="size-3.5"
        strokeWidth={1.5}
      />
    </button>
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) editor.load();
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-label="Choose an editor"
          className={cn(
            ICON,
            "w-4 rounded-r-[var(--radius-control)] data-[state=open]:bg-[oklch(var(--shell-row-hover))]",
          )}
          type="button"
        >
          <ChevronDown
            aria-hidden="true"
            className="size-3"
            strokeWidth={1.5}
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuLabel className="text-muted-foreground">
          Open in
        </DropdownMenuLabel>
        <EditorRows
          {...(editor.choices === undefined ? {} : { choices: editor.choices })}
          onPick={(editorId) => {
            editor.open({ editorId });
          }}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  </span>
);

/**
 * Open in editor in a Session's header: the worktree opens in an editor on
 * the Node's machine. A refusal shows the Node's words beside it until the
 * next open. It shows in a header 480 px wide or more, as the git chips do:
 * a phone is not the Node's machine. Nothing shows where the page cannot
 * open an editor.
 */
export const OpenInEditorButton = ({
  sessionId,
}: {
  readonly sessionId: string;
}) => {
  const editor = useOpenInEditor(sessionId);
  if (editor === undefined) return null;
  return (
    <span className="hidden min-w-0 items-center gap-x-1 [@container(min-width:480px)]:inline-flex">
      {editor.failure === undefined ? null : (
        <span
          className="max-w-48 truncate text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-status-failed))]"
          role="status"
          title={editor.failure}
        >
          {editor.failure}
        </span>
      )}
      <Controls editor={editor} />
    </span>
  );
};
