"use client";

import { type ReactNode, useState } from "react";

import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
} from "@vllnt/ui";

import { GoalSection } from "../goal";
import { useCommand } from "../host";
import {
  recoveryOf,
  type SessionEntry,
  statusOf,
  titleOf,
} from "../session-state";

import { archiveSession, renameSession, stopSession } from "./session-commands";

/** The length of the Git revision a person reads, in characters. */
const REVISION_SHOWN = 7;

const Field = ({
  children,
  label,
}: {
  readonly children: ReactNode;
  readonly label: string;
}) => (
  <div className="flex items-baseline justify-between gap-3">
    <dt className="shrink-0 text-muted-foreground">{label}</dt>
    <dd className="min-w-0 truncate text-right">{children}</dd>
  </div>
);

/** The status the pane names: a recovery in place of the `starting` the Node reports for it. */
const statusWordOf = (session: SessionEntry["session"]): string => {
  const recovery = recoveryOf(session);
  if (recovery === undefined) return statusOf(session).replaceAll("_", " ");
  return recovery === "stopped" ? "recovery stopped" : "recovering";
};

/** A Session's record as the pane shows it, limited to what the record carries. */
export const SessionRecord = ({ entry }: { readonly entry: SessionEntry }) => {
  const { session } = entry;
  const { executor, worktree } = session;
  return (
    <dl className="space-y-1" data-testid="session-record">
      <Field label="Status">{statusWordOf(session)}</Field>
      {worktree === undefined ? null : (
        <>
          <Field label="Branch">
            <code className="code-pill">{worktree.branch}</code>
          </Field>
          <Field label="Base ref">
            <code className="code-pill">{worktree.baseRef}</code>{" "}
            <span className="text-muted-foreground">
              {worktree.baseRevision.slice(0, REVISION_SHOWN)}
            </span>
          </Field>
          <Field label="Worktree">{worktree.state}</Field>
        </>
      )}
      {executor === undefined ? null : (
        <Field label="Harness">{executor.kind}</Field>
      )}
      {executor?.model === undefined ? null : (
        <Field label="Model">{executor.model}</Field>
      )}
      {executor?.effort === undefined ? null : (
        <Field label="Effort">{executor.effort}</Field>
      )}
    </dl>
  );
};

/** The rename form: a field with the current title, then Save and Cancel. */
const RenameForm = ({
  busy,
  onCancel,
  onSave,
  title,
}: {
  readonly busy: boolean;
  readonly onCancel: () => void;
  readonly onSave: (title: string) => void;
  readonly title: string;
}) => {
  const [draft, setDraft] = useState(title);
  const trimmed = draft.trim();
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed !== "") onSave(trimmed);
      }}
    >
      <Input
        aria-label="Session title"
        className="h-7 font-mono text-xs"
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        value={draft}
      />
      <div className="flex gap-2">
        <Button
          disabled={busy || trimmed === ""}
          size="sm"
          type="submit"
          variant="outline"
        >
          Save title
        </Button>
        <Button
          disabled={busy}
          onClick={onCancel}
          size="sm"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
};

/** A button that asks before it runs: the action waits behind a confirmation. */
const Confirmed = ({
  action,
  children,
  description,
  disabled,
  onConfirm,
  title,
}: {
  /** What the confirming button says: the verb and what it acts on. */
  readonly action: string;
  readonly children: ReactNode;
  readonly description: string;
  readonly disabled: boolean;
  readonly onConfirm: () => void;
  readonly title: string;
}) => (
  <AlertDialog>
    <AlertDialogTrigger asChild>
      <Button disabled={disabled} size="sm" type="button" variant="outline">
        {children}
      </Button>
    </AlertDialogTrigger>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>{action}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

const ENDED = new Set(["stopped", "stopping"]);

/** The three commands of a Session: Rename edits in place; Stop and Archive ask first. */
export const Actions = ({
  busy,
  entry,
  onArchive,
  onRename,
  onStop,
}: {
  readonly busy: boolean;
  readonly entry: SessionEntry;
  readonly onArchive: () => void;
  readonly onRename: () => void;
  readonly onStop: () => void;
}) => {
  const { state, worktree } = entry.session;
  const title = titleOf(entry);
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        disabled={busy}
        onClick={onRename}
        size="sm"
        type="button"
        variant="outline"
      >
        Rename
      </Button>
      <Confirmed
        action="Stop Session"
        description={`Stops ${title}. It keeps its record and its worktree.`}
        disabled={busy || ENDED.has(state)}
        onConfirm={onStop}
        title="Stop this Session?"
      >
        Stop
      </Confirmed>
      <Confirmed
        action="Archive Session"
        description={`Stops ${title}, keeps its work on its branch and has the Node remove its worktree.`}
        disabled={
          busy || (worktree !== undefined && worktree.state !== "active")
        }
        onConfirm={onArchive}
        title="Archive this Session?"
      >
        Archive
      </Confirmed>
    </div>
  );
};

/**
 * The Details tab: what the Session's record carries (worktree, branch, base
 * ref, harness), and its three commands. Every command goes to the Node with
 * the revision the page read; a refusal shows the Node's own words.
 */
export const Details = ({
  entry,
  onChanged,
}: {
  readonly entry: SessionEntry;
  /** Called after the Node took a command, so the screen reads again. */
  readonly onChanged: () => void;
}) => {
  const { session } = entry;
  const target = { revision: session.revision, sessionId: session.id };
  const command = useCommand<unknown>();
  const [renaming, setRenaming] = useState(false);
  const busy = command.state.status === "running";
  return (
    <div className="space-y-4">
      <SessionRecord entry={entry} />
      <GoalSection sessionId={session.id} />
      {renaming ? (
        <RenameForm
          busy={busy}
          onCancel={() => {
            setRenaming(false);
            command.reset();
          }}
          onSave={(title) => {
            command.run(renameSession(target, title), () => {
              setRenaming(false);
              onChanged();
            });
          }}
          title={session.title ?? ""}
        />
      ) : (
        <Actions
          busy={busy}
          entry={entry}
          onArchive={() => {
            command.run(archiveSession(target), onChanged);
          }}
          onRename={() => {
            command.reset();
            setRenaming(true);
          }}
          onStop={() => {
            command.run(stopSession(target), onChanged);
          }}
        />
      )}
      {command.state.status === "failed" ? (
        <Alert role="alert" variant="destructive">
          <AlertDescription>{command.state.text}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
};
