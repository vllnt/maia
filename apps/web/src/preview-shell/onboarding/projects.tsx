import { useId, useState } from "react";

import { cn, Input } from "@vllnt/ui";

import { FoundRepositories } from "../new-project";
import {
  ActionButton,
  Block,
  INPUT,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../settings";
import { StatusChip } from "../settings";

import type {
  Loadable,
  ProjectRow,
  ProjectsView,
  ReceiptLine,
  RepositorySuggestion,
  Run,
} from "./model";
import { BlockedNote, Receipts, RunFailure, SkeletonRows } from "./parts";

/** The last part of a path, as the Project's default name. */
const nameOfPath = (path: string) =>
  path.split("/").findLast((part) => part !== "") ?? "";

export type ProjectsStepProps = {
  /** Reads the Node again once the person adds found repositories. */
  readonly onFound?: () => void;
  readonly onRegister: (input: {
    readonly name: string;
    readonly path: string;
  }) => void;
  readonly register: Run<ReceiptLine>;
  readonly view: Loadable<ProjectsView>;
};

/** What the form registers, in words, and its Register button. */
const RegisterFooter = ({
  name,
  path,
  running,
}: {
  readonly name: string;
  readonly path: string;
  readonly running: boolean;
}) => {
  const absolute = path.startsWith("/");
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p className={cn(META_TEXT, MUTED)}>
        {absolute
          ? `Registers ${path} as ${name}. Reversible: archive the Project to undo.`
          : "An absolute path to a Git repository."}
      </p>
      <ActionButton
        disabled={!absolute || name === "" || running}
        primary
        submit
      >
        {running ? "Registering…" : "Register"}
      </ActionButton>
    </div>
  );
};

const RegisterForm = ({
  onRegister,
  register,
}: Pick<ProjectsStepProps, "onRegister" | "register">) => {
  const pathId = useId();
  const nameId = useId();
  const [path, setPath] = useState("");
  const [name, setName] = useState("");
  const shownName = name === "" ? nameOfPath(path) : name;
  const absolute = path.startsWith("/");
  return (
    <form
      className="space-y-3 px-4 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!absolute || shownName === "") return;
        onRegister({ name: shownName, path: path.trim() });
      }}
    >
      <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
        <div className="space-y-1">
          <label className={cn(META_TEXT, SECONDARY)} htmlFor={pathId}>
            Repository path on the Node&apos;s machine
          </label>
          <Input
            autoComplete="off"
            className={cn(INPUT, "font-mono")}
            id={pathId}
            onChange={(event) => {
              setPath(event.target.value);
            }}
            placeholder="/home/you/code/repository"
            spellCheck={false}
            value={path}
          />
        </div>
        <div className="space-y-1">
          <label className={cn(META_TEXT, SECONDARY)} htmlFor={nameId}>
            Project name
          </label>
          <Input
            autoComplete="off"
            className={INPUT}
            id={nameId}
            onChange={(event) => {
              setName(event.target.value);
            }}
            placeholder={nameOfPath(path) || "Name"}
            value={name}
          />
        </div>
      </div>
      <RegisterFooter
        name={shownName}
        path={path.trim()}
        running={register.status === "running"}
      />
    </form>
  );
};

const ProjectItem = ({ project }: { readonly project: ProjectRow }) => (
  <Item className="flex items-start justify-between gap-x-3">
    <div className="min-w-0">
      <p className={cn(ROW_TEXT, PRIMARY)}>{project.name}</p>
      <p className={cn("truncate font-mono", META_TEXT, MUTED)}>
        {project.path ?? project.id}
      </p>
    </div>
    {project.pending === true ? (
      <StatusChip tone="needs-you">Registering</StatusChip>
    ) : null}
  </Item>
);

/** The repositories the found sessions worked in that no Project holds, each one Register away. */
const Suggestions = ({
  onRegister,
  register,
  suggestions,
}: Pick<ProjectsStepProps, "onRegister" | "register"> & {
  readonly suggestions: readonly RepositorySuggestion[];
}) => (
  <Block count={suggestions.length} title="Repositories the CLIs worked in">
    <ItemList>
      {suggestions.map((suggestion) => (
        <Item
          className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
          key={suggestion.path}
        >
          <div className="min-w-0">
            <p className={cn(ROW_TEXT, PRIMARY)}>{suggestion.name}</p>
            <p className={cn("truncate font-mono", META_TEXT, MUTED)}>
              {suggestion.path}
            </p>
          </div>
          <ActionButton
            disabled={register.status === "running"}
            label={`Register ${suggestion.name}`}
            onClick={() => {
              onRegister(suggestion);
            }}
          >
            Register
          </ActionButton>
        </Item>
      ))}
    </ItemList>
  </Block>
);

/**
 * Projects: the Node's Projects, the Git repositories the Node found on its
 * machine, the repositories the found sessions worked in that no Project
 * holds, and a path to register any other repository.
 */
export const ProjectsStep = ({
  onFound,
  onRegister,
  register,
  view,
}: ProjectsStepProps) => {
  if (view.status === "loading")
    return (
      <Block title="Projects">
        <SkeletonRows />
      </Block>
    );
  if (view.status === "failed") return <Notice>{view.text}</Notice>;
  const { projects, suggestions, worktrees } = view.value;
  return (
    <div className="space-y-6">
      <Block count={projects.length} title="Projects on this Node">
        {projects.length === 0 ? (
          <p className={cn("px-4 py-3", ROW_TEXT, MUTED)}>No Project yet.</p>
        ) : (
          <ItemList>
            {projects.map((project) => (
              <ProjectItem key={project.id} project={project} />
            ))}
          </ItemList>
        )}
      </Block>
      <FoundRepositories onAdded={() => onFound?.()} />
      {suggestions.length === 0 ? null : (
        <Suggestions
          onRegister={onRegister}
          register={register}
          suggestions={suggestions}
        />
      )}
      <Block title="Add a repository">
        <RegisterForm onRegister={onRegister} register={register} />
      </Block>
      <RunFailure run={register} />
      {register.status === "done" ? (
        <Receipts lines={[register.value]} />
      ) : null}
      <Block title="Existing worktrees">
        <BlockedNote blocked={worktrees} title="Import a worktree" />
      </Block>
    </div>
  );
};
