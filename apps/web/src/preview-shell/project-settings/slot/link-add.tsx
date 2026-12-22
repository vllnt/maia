"use client";

import { useId, useState } from "react";

import { cn } from "@vllnt/ui";

import { type GithubRepository, useGithubSearch } from "../../new-project";
import { CliOnly } from "../../node-flow";
import type { LinkMachine, LinkRequest, LinkTag } from "../model";
import { BUTTON, ERROR, FIELD, META, NAME, PRIMARY } from "../model";

import { folderProblemOf, isRepoLinked } from "./links-rules";
import { useLinksReader } from "./slot";

type Target = Extract<LinkRequest["change"], { kind: "link" }>["target"];

/** One GitHub repository in the search: its name, then Link, or Linked when the Project holds it. */
const RepoResult = ({
  linked,
  onLink,
  repository,
}: {
  readonly linked: boolean;
  readonly onLink: () => void;
  readonly repository: GithubRepository;
}) => (
  <li className="flex min-h-9 items-center gap-x-2 px-1">
    <span className="min-w-0 flex-1">
      <span className={cn(NAME, "block")} title={repository.name}>
        {repository.name}
      </span>
      <span className={cn(META, "block truncate")}>{repository.host}</span>
    </span>
    <button
      aria-label={`Link ${repository.name}`}
      className={BUTTON}
      disabled={linked}
      onClick={onLink}
      type="button"
    >
      {linked ? "Linked" : "Link"}
    </button>
  </li>
);

/**
 * The repository search of Add Project (`source-control.repositories.list`
 * through the host's `gh`), each match a press that links it: the page's
 * own Node keeps a repository link.
 */
export const AddRepo = ({
  command,
  onLink,
  tags,
}: {
  /** The CLI line that links a repository where the page cannot search. */
  readonly command: string;
  readonly onLink: (target: Target) => void;
  readonly tags: readonly LinkTag[];
}) => {
  const { list, query, search } = useGithubSearch();
  if (list.status === "none")
    return (
      <CliOnly
        command={command}
        missing="This page cannot search GitHub through the Node."
      />
    );
  return (
    <div className="flex flex-col gap-y-2">
      <input
        aria-label="Search GitHub repositories to link"
        autoComplete="off"
        className={cn(FIELD, "h-8")}
        onChange={(event) => {
          search(event.target.value);
        }}
        placeholder="Search, or owner/name"
        spellCheck={false}
        value={query}
      />
      {list.status === "loading" ? (
        <p className={META} role="status">
          Asking GitHub…
        </p>
      ) : list.status === "blocked" ? (
        <CliOnly
          command={command}
          missing="GitHub cannot list repositories through the Node now."
        />
      ) : list.repositories.length === 0 ? (
        <p className={META}>No repository matched.</p>
      ) : (
        <ul className="flex max-h-56 flex-col overflow-y-auto">
          {list.repositories.map((repository) => (
            <RepoResult
              key={`${repository.host}/${repository.name}`}
              linked={isRepoLinked(tags, repository.host, repository.name)}
              onLink={() => {
                onLink({
                  host: repository.host.toLowerCase(),
                  kind: "repo",
                  repository: repository.name,
                });
              }}
              repository={repository}
            />
          ))}
        </ul>
      )}
    </div>
  );
};

/** The machine pick: every machine whose Node answered the links read. */
const MachinePick = ({
  machines,
  onPick,
  picked,
}: {
  readonly machines: readonly LinkMachine[];
  readonly onPick: (machine: LinkMachine) => void;
  readonly picked: LinkMachine;
}) => (
  <select
    aria-label="Machine"
    className={cn(FIELD, "h-8")}
    onChange={(event) => {
      const next = machines.find(({ key }) => key === event.target.value);
      if (next !== undefined) onPick(next);
    }}
    value={picked.key}
  >
    {machines.map((machine) => (
      <option key={machine.key} value={machine.key}>
        {machine.label}
      </option>
    ))}
  </select>
);

/** The folder path, offering the folders the machine's Node found. */
const PathField = ({
  onChange,
  suggestions,
  value,
}: {
  readonly onChange: (value: string) => void;
  readonly suggestions: readonly string[];
  readonly value: string;
}) => {
  const listId = useId();
  return (
    <>
      <input
        aria-label="Folder path"
        autoComplete="off"
        className={cn(FIELD, "h-8")}
        list={listId}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder="/srv/work/design"
        spellCheck={false}
        value={value}
      />
      <datalist id={listId}>
        {suggestions.map((suggestion) => (
          <option key={suggestion} value={suggestion} />
        ))}
      </datalist>
    </>
  );
};

/**
 * A folder on one machine: pick the machine, then a path its Node suggests
 * (`project.discover`) or a typed one, and an optional label. That Node
 * checks the folder on its own machine when it previews the link.
 */
export const AddFolder = ({
  machines,
  onLink,
}: {
  readonly machines: readonly LinkMachine[];
  readonly onLink: (machine: LinkMachine, target: Target) => void;
}) => {
  const [first] = machines;
  const [picked, setPicked] = useState<string | undefined>(first?.key);
  const [path, setPath] = useState("");
  const [label, setLabel] = useState("");
  const [tried, setTried] = useState(false);
  const machine = machines.find(({ key }) => key === picked) ?? first;
  const suggestions = useLinksReader().useSuggestions(machine?.key ?? "");
  if (machine === undefined) return null;
  const problem = folderProblemOf(path);
  return (
    <form
      className="flex flex-col gap-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (problem !== undefined) return;
        const named = label.trim();
        onLink(machine, {
          kind: "folder",
          ...(named === "" ? {} : { label: named }),
          path: path.trim(),
        });
      }}
    >
      <MachinePick
        machines={machines}
        onPick={(next) => {
          setPicked(next.key);
        }}
        picked={machine}
      />
      <PathField onChange={setPath} suggestions={suggestions} value={path} />
      <input
        aria-label="Label (optional)"
        autoComplete="off"
        className={cn(FIELD, "h-8")}
        onChange={(event) => {
          setLabel(event.target.value);
        }}
        placeholder="Label (optional)"
        value={label}
      />
      {tried && problem !== undefined ? (
        <p className={ERROR} role="alert">
          {problem}
        </p>
      ) : null}
      <button className={cn(PRIMARY, "self-start")} type="submit">
        Link folder
      </button>
    </form>
  );
};
