"use client";

import { type ReactNode, type SyntheticEvent, useId, useState } from "react";

import {
  cn,
  Input,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@vllnt/ui";

import { FlowOutcome } from "../node-flow";
import {
  ActionButton,
  INPUT,
  META_TEXT,
  SECONDARY,
  TONE_TEXT,
} from "../settings";

import { FoundRepositoriesOf } from "./found";
import { GithubRepositories } from "./github";
import { draftOf, nameOfPath, pathProblemOf } from "./rules";
import {
  type AddedMany,
  type AddedProject,
  type AddState,
  type ProjectAdd,
  useProjectAdd,
  useProjectFind,
} from "./slot";

const META = cn(META_TEXT, SECONDARY, "[overflow-wrap:anywhere]");

/** One labelled field: its input, what sits beside it, and what is wrong with it. */
const Field = ({
  aside,
  children,
  label,
  problem,
}: {
  readonly aside?: ReactNode;
  readonly children: (id: string) => ReactNode;
  readonly label: string;
  readonly problem?: string;
}) => {
  const id = useId();
  return (
    <div className="flex flex-col gap-y-1.5">
      <label className={META} htmlFor={id}>
        {label}
      </label>
      <div className="flex gap-x-2">
        {children(id)}
        {aside}
      </div>
      {problem === undefined ? null : (
        <p className={cn(META_TEXT, TONE_TEXT.broken)}>{problem}</p>
      )}
    </div>
  );
};

/** The Node's refusal as the flows show one, with its own words folded under. */
const Refusal = ({ state }: { readonly state: AddState }) =>
  state.status === "failed" ? (
    <FlowOutcome
      state={{
        ...(state.detail === undefined ? {} : { detail: state.detail }),
        step: "failed",
        text: state.text,
      }}
    />
  ) : null;

/** The repository's folder: typed, or chosen with the host's chooser when it has one. */
const FolderField = ({
  onChange,
  onFailed,
  path,
  pickFolder,
  problem,
}: {
  readonly onChange: (path: string) => void;
  readonly onFailed: (text: string) => void;
  readonly path: string;
  readonly pickFolder?: ProjectAdd["pickFolder"];
  readonly problem?: string;
}) => (
  <Field
    aside={
      pickFolder === undefined ? undefined : (
        <ActionButton
          onClick={() => {
            pickFolder(onChange, onFailed);
          }}
        >
          Choose…
        </ActionButton>
      )
    }
    label="Folder"
    {...(problem === undefined ? {} : { problem })}
  >
    {(id) => (
      <Input
        aria-invalid={problem !== undefined}
        autoComplete="off"
        className={cn(INPUT, "min-w-0 flex-1 font-mono")}
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder="/path/to/repository"
        spellCheck={false}
        value={path}
      />
    )}
  </Field>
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
        onFailed={setChooserProblem}
        path={path}
        {...(pickFolder === undefined ? {} : { pickFolder })}
        {...(problem === undefined ? {} : { problem })}
      />
      <Field label="Name">
        {(id) => (
          <Input
            autoComplete="off"
            className={cn(INPUT, "min-w-0 flex-1")}
            id={id}
            onChange={(event) => {
              setName(event.target.value);
            }}
            placeholder={nameOfPath(path.trim()) || "Name"}
            value={name}
          />
        )}
      </Field>
      <div className={META}>
        <p>
          {draft === undefined
            ? "The folder of a Git repository. The Node checks it when you add it."
            : `Adds ${draft.path} as ${draft.name}.`}
        </p>
        {machine === undefined ? null : <p>Node: {machine}</p>}
      </div>
      <Refusal state={state} />
      <div className="flex justify-end gap-x-2">
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
        <ActionButton disabled={draft === undefined || adding} primary submit>
          {adding ? "Adding…" : "Add Project"}
        </ActionButton>
      </div>
    </form>
  );
};

/** The repositories the Node found and the GitHub ones, over one discovery read. */
const Proposals = ({
  onAdded,
}: {
  readonly onAdded: (result: AddedMany) => void;
}) => {
  const find = useProjectFind();
  return (
    <>
      <FoundRepositoriesOf find={find} onAdded={onAdded} />
      <GithubRepositories find={find} onAdded={onAdded} />
    </>
  );
};

/**
 * The New Project sheet: the repositories the Node found on its machine,
 * to tick and add in one press, the GitHub repositories to search, each
 * checkout the Node found added in one press, then the folder of a Git repository on the Node's
 * machine (typed, or chosen with the host's folder chooser), the Project's
 * name (the folder's unless the person types one), the preview of what one
 * press adds, and Add Project. The Node registers the repository; once it
 * answers, the sheet closes and `onAdded` gets the new Project and its
 * Workspace. A refusal keeps the form and says why; after adding found
 * repositories, the sheet closes unless the Node refused one.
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
      <Proposals
        onAdded={({ added, refused }) => {
          const [first] = added;
          if (refused.length === 0) onOpenChange(false);
          if (first !== undefined) onAdded(first);
        }}
      />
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
