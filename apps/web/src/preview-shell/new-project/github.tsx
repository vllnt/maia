"use client";

import { useState } from "react";

import { cn, Input } from "@vllnt/ui";

import { ShellLink } from "../navigation";
import {
  ActionButton,
  Block,
  FOCUS,
  INPUT,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  sectionHref,
} from "../settings";

import { nameOfPath, withCheckouts } from "./rules";
import {
  type AddedMany,
  type Found,
  type GithubBlock,
  type GithubList,
  type GithubRepository,
  type ProjectFind,
  useGithubSearch,
} from "./slot";

type Listed = GithubRepository & { readonly path?: string };

/** What each state says in one line; the person fixes the first three in Settings. */
const BLOCKED: Readonly<Record<GithubBlock, string>> = {
  ["host_authority_off"]:
    "GitHub needs host authority, which is off on the Node.",
  ["rate_limited"]: "GitHub asked the Node to wait. Try again in a minute.",
  ["signed_out"]: "The gh CLI on the Node's machine is signed out.",
  ["tool_missing"]: "The gh CLI is not on the Node's machine.",
  unavailable: "GitHub did not answer in time. Type again to retry.",
};

const FIXED_IN_SETTINGS: ReadonlySet<GithubBlock> = new Set([
  "host_authority_off",
  "signed_out",
  "tool_missing",
]);

/** The words under a repository's name: its description, else its visibility and last push. */
const metaOf = (repository: Listed) =>
  repository.description ??
  [
    repository.private ? "Private" : "Public",
    repository.pushedAt === undefined
      ? undefined
      : `pushed ${repository.pushedAt.slice(0, 10)}`,
  ]
    .filter((part) => part !== undefined)
    .join(" · ");

/** One repository: its name and words, then Add when the Node's machine holds its checkout. */
const GithubRow = ({
  adding,
  onAdd,
  repository,
}: {
  readonly adding: boolean;
  readonly onAdd: (path: string) => void;
  readonly repository: Listed;
}) => (
  <Item className="flex items-center gap-x-3 px-4 py-2.5">
    <span className="min-w-0 flex-1">
      <span
        className={cn("block truncate", ROW_TEXT, PRIMARY)}
        title={repository.name}
      >
        {repository.name}
      </span>
      <span
        className={cn("block truncate", META_TEXT, MUTED)}
        title={repository.path ?? metaOf(repository)}
      >
        {repository.path ?? metaOf(repository)}
      </span>
    </span>
    {repository.path === undefined ? (
      <span className={cn("shrink-0", META_TEXT, MUTED)}>
        Not on this machine
      </span>
    ) : (
      <ActionButton
        disabled={adding}
        label={`Add ${repository.name}`}
        onClick={() => {
          if (repository.path !== undefined) onAdd(repository.path);
        }}
      >
        Add
      </ActionButton>
    )}
  </Item>
);

/** Why there is no list, in one line, and where the person fixes it. */
const Blocked = ({ state }: { readonly state: GithubBlock }) => (
  <p className={cn("px-4 py-3", META_TEXT, MUTED)} role="status">
    {BLOCKED[state]}{" "}
    {FIXED_IN_SETTINGS.has(state) ? (
      <ShellLink
        className={cn("underline", FOCUS)}
        href={sectionHref("source-control")}
      >
        Fix in Settings › Source control
      </ShellLink>
    ) : null}
  </p>
);

/** The list as its read stands: asking, why there is none, the rows, or no match. */
const GithubBody = ({
  adding,
  found,
  list,
  onAdd,
}: {
  readonly adding: boolean;
  readonly found: Found;
  readonly list: GithubList;
  readonly onAdd: (repository: Listed, path: string) => void;
}) => {
  if (list.status === "loading")
    return (
      <p className={cn("px-4 py-3", META_TEXT, MUTED)} role="status">
        Asking GitHub…
      </p>
    );
  if (list.status === "blocked") return <Blocked state={list.state} />;
  if (list.status === "none") return null;
  const rows = withCheckouts(
    list.repositories,
    found.status === "ready" ? found.repositories : [],
  );
  if (rows.length === 0)
    return (
      <p className={cn("px-4 py-3", META_TEXT, MUTED)}>
        No repository matched.
      </p>
    );
  return (
    <div className="max-h-72 overflow-y-auto">
      <ItemList>
        {rows.map((repository) => (
          <GithubRow
            adding={adding}
            key={repository.name}
            onAdd={(path) => {
              onAdd(repository, path);
            }}
            repository={repository}
          />
        ))}
      </ItemList>
    </div>
  );
};

/**
 * The GitHub repositories the host's signed-in `gh` reaches, searched as
 * the person types: the account's own first, then GitHub's search, and
 * `owner/text` looks under one owner. A repository whose checkout the Node
 * found on its machine adds that folder as a Project in one press. When
 * `gh` is missing or signed out, one line says so and links to Settings.
 * It shows nothing where the page cannot ask the Node.
 */
export const GithubRepositories = ({
  find,
  onAdded,
}: {
  readonly find: ProjectFind;
  readonly onAdded: (result: AddedMany) => void;
}) => {
  const { list, query, search } = useGithubSearch();
  const [adding, setAdding] = useState(false);
  if (list.status === "none") return null;
  return (
    <Block title="GitHub">
      <div className="space-y-3 py-3">
        <div className="px-4">
          <Input
            aria-label="Search GitHub repositories"
            autoComplete="off"
            className={INPUT}
            onChange={(event) => {
              search(event.target.value);
            }}
            placeholder="Search, or owner/name"
            spellCheck={false}
            value={query}
          />
        </div>
        <GithubBody
          adding={adding}
          found={find.found}
          list={list}
          onAdd={(repository, path) => {
            setAdding(true);
            find.addMany(
              [{ name: nameOfPath(repository.name), path }],
              (outcome) => {
                setAdding(false);
                onAdded(outcome);
              },
            );
          }}
        />
        {list.status === "ready" && list.limited ? (
          <p className={cn("px-4", META_TEXT, MUTED)}>
            More repositories match; type more of the name.
          </p>
        ) : null}
      </div>
    </Block>
  );
};
