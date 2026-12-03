"use client";

import { type SyntheticEvent, useId, useState } from "react";

import {
  cn,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@vllnt/ui";
import { FolderOpen } from "lucide-react";

import { draftOf, nameOfPath, pathProblemOf, type ProjectDraft } from "./rules";
import { type AddedProject, type AddState, useProjectAdd } from "./slot";

const FOCUS =
  "outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";
const FIELD = cn(
  "h-9 w-full min-w-0 rounded-[0.5rem] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] placeholder:text-[oklch(var(--shell-text-placeholder))]",
  FOCUS,
);
const LABEL =
  "text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const ERROR =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))] [overflow-wrap:anywhere]";
const BUTTON = cn(
  "inline-flex h-9 shrink-0 items-center justify-center gap-x-1.5 rounded-[0.4375rem] border border-[oklch(var(--shell-divider))] px-3 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-50",
  FOCUS,
);
const PRIMARY = cn(
  BUTTON,
  "border-transparent bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-soft))]",
);

/** The Node's refusal, with its own words folded under the plain line. */
const Refusal = ({ state }: { readonly state: AddState }) =>
  state.status === "failed" ? (
    <div className={ERROR} role="alert">
      <p>{state.text}</p>
      {state.detail === undefined ? null : (
        <details className="mt-1 text-[oklch(var(--shell-text-secondary))]">
          <summary className="cursor-pointer select-none">
            What the Node said
          </summary>
          <span className="mt-0.5 block">{state.detail}</span>
        </details>
      )}
    </div>
  ) : null;

/** What one press of Add Project registers: the preview the person confirms. */
const Preview = ({
  draft,
  machine,
}: {
  readonly draft?: ProjectDraft;
  readonly machine?: string;
}) => (
  <div className={cn(META, "[overflow-wrap:anywhere]")}>
    <p>
      {draft === undefined
        ? "The folder of a Git repository. The Node checks it when you add it."
        : `Adds ${draft.path} as ${draft.name}.`}
    </p>
    {machine === undefined ? null : <p>Node: {machine}</p>}
  </div>
);

/** The folder field, with the host's chooser beside it when it has one. */
const FolderField = ({
  onChange,
  onChoose,
  problem,
  value,
}: {
  readonly onChange: (path: string) => void;
  readonly onChoose?: () => void;
  readonly problem?: string;
  readonly value: string;
}) => {
  const id = useId();
  const problemId = useId();
  return (
    <div className="flex flex-col gap-y-1.5">
      <label className={LABEL} htmlFor={id}>
        Folder
      </label>
      <div className="flex gap-x-2">
        <input
          aria-describedby={problem === undefined ? undefined : problemId}
          aria-invalid={problem !== undefined}
          autoComplete="off"
          className={cn(FIELD, "font-mono")}
          id={id}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          placeholder="/path/to/repository"
          spellCheck={false}
          type="text"
          value={value}
        />
        {onChoose === undefined ? null : (
          <button className={BUTTON} onClick={onChoose} type="button">
            <FolderOpen aria-hidden="true" className="h-3.5 w-3.5" />
            Choose…
          </button>
        )}
      </div>
      {problem === undefined ? null : (
        <p className={ERROR} id={problemId}>
          {problem}
        </p>
      )}
    </div>
  );
};

/** The Project's name: the folder's until the person types one. */
const NameField = ({
  onChange,
  path,
  value,
}: {
  readonly onChange: (name: string) => void;
  readonly path: string;
  readonly value: string;
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-y-1.5">
      <label className={LABEL} htmlFor={id}>
        Name
      </label>
      <input
        autoComplete="off"
        className={FIELD}
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder={nameOfPath(path.trim()) || "Name"}
        type="text"
        value={value}
      />
    </div>
  );
};

/** Cancel, and the one press that adds the Project. */
const Buttons = ({
  adding,
  disabled,
  onCancel,
}: {
  readonly adding: boolean;
  readonly disabled: boolean;
  readonly onCancel: () => void;
}) => (
  <div className="flex justify-end gap-x-2">
    <button className={BUTTON} onClick={onCancel} type="button">
      Cancel
    </button>
    <button className={PRIMARY} disabled={disabled || adding} type="submit">
      {adding ? "Adding…" : "Add Project"}
    </button>
  </div>
);

/** The form inside the sheet; `onAdded` runs once the Node registered the Project. */
const NewProjectForm = ({
  onAdded,
  onCancel,
}: {
  readonly onAdded: (added: AddedProject) => void;
  readonly onCancel: () => void;
}) => {
  const { add, machine, pickFolder, reset, state } = useProjectAdd();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const [chooserProblem, setChooserProblem] = useState<string>();
  const problem = pathProblemOf(path) ?? chooserProblem;
  const draft = draftOf(path, name);
  const adding = state.status === "adding";
  const changePath = (next: string) => {
    setPath(next);
    setChooserProblem(undefined);
    reset();
  };
  const handleSubmit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (draft !== undefined && !adding) add(draft, onAdded);
  };
  return (
    <form className="flex flex-col gap-y-4" onSubmit={handleSubmit}>
      <FolderField
        onChange={changePath}
        {...(pickFolder === undefined
          ? {}
          : {
              onChoose: () => {
                pickFolder(changePath, setChooserProblem);
              },
            })}
        {...(problem === undefined ? {} : { problem })}
        value={path}
      />
      <NameField onChange={setName} path={path} value={name} />
      <Preview
        {...(draft === undefined ? {} : { draft })}
        {...(machine === undefined ? {} : { machine })}
      />
      <Refusal state={state} />
      <Buttons
        adding={adding}
        disabled={draft === undefined}
        onCancel={onCancel}
      />
    </form>
  );
};

/**
 * The New Project sheet: the folder of a Git repository on the Node's
 * machine (typed, or chosen with the host's folder chooser), the Project's
 * name (the folder's unless the person types one), the preview of what one
 * press adds, and Add Project. The Node registers the repository and
 * answers with its receipt; `onAdded` gets the new Project and its Workspace after the
 * sheet closes. A refusal keeps the form and says why.
 */
export const NewProjectSheet = ({
  onAdded,
  onOpenChange,
  open,
}: {
  readonly onAdded: (added: AddedProject) => void;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => (
  <Sheet onOpenChange={onOpenChange} open={open}>
    <SheetContent
      className="flex w-full flex-col gap-y-5 overflow-y-auto border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-6 sm:max-w-[30rem]"
      side="right"
    >
      <div className="flex flex-col gap-y-1">
        <SheetTitle className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
          New Project
        </SheetTitle>
        <SheetDescription className={META}>
          A Git repository on the Node&apos;s machine. Its Sessions and Agents
          work in it.
        </SheetDescription>
      </div>
      <NewProjectForm
        onAdded={(added) => {
          onOpenChange(false);
          onAdded(added);
        }}
        onCancel={() => {
          onOpenChange(false);
        }}
      />
    </SheetContent>
  </Sheet>
);
