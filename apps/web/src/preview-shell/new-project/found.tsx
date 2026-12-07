"use client";

import { useState } from "react";

import { cn, Input } from "@vllnt/ui";

import {
  ActionButton,
  Block,
  INPUT,
  Item,
  ItemList,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  TONE_TEXT,
} from "../settings";

import { addManyPreviewOf, matchingRepositories } from "./rules";
import {
  type AddedMany,
  type FoundRepository,
  type ProjectFind,
  useProjectFind,
} from "./slot";

/** Where the repository lives, as one line: its remote when it has one, else its folder. */
const placeOf = ({ path, remote }: FoundRepository) =>
  remote === undefined ? path : `${remote.host}/${remote.repository}`;

/** One found repository with its tick box; the whole row toggles it. */
const FoundRow = ({
  onToggle,
  picked,
  repository,
}: {
  readonly onToggle: () => void;
  readonly picked: boolean;
  readonly repository: FoundRepository;
}) => (
  <Item className="p-0">
    <label className="flex cursor-pointer items-center gap-x-3 px-4 py-2.5">
      <input checked={picked} onChange={onToggle} type="checkbox" />
      <span className="min-w-0 flex-1">
        <span className={cn("block truncate", ROW_TEXT, PRIMARY)}>
          {repository.name}
        </span>
        <span
          className={cn("block truncate font-mono", META_TEXT, MUTED)}
          title={placeOf(repository)}
        >
          {placeOf(repository)}
        </span>
      </span>
      <span className={cn("shrink-0", META_TEXT, MUTED)}>
        {repository.lastActivityAt?.slice(0, 10) ?? ""}
      </span>
    </label>
  </Item>
);

/** The words for what the last Add did: the count the Node added, and each refusal. */
const Outcome = ({ result }: { readonly result: AddedMany }) => (
  <div className={cn("space-y-1 px-4", META_TEXT)} role="status">
    {result.added.length === 0 ? null : (
      <p className={MUTED}>
        Added {String(result.added.length)}{" "}
        {result.added.length === 1 ? "Project" : "Projects"}.
      </p>
    )}
    {result.refused.map(({ name, text }) => (
      <p className={TONE_TEXT.broken} key={name}>
        {name}: {text}
      </p>
    ))}
  </div>
);

/** The words on the Add button for this count of picks; the count tells it from the form's Add Project. */
const addLabelOf = (count: number, adding: boolean) => {
  if (adding) return "Adding…";
  if (count === 0) return "Add Projects";
  return `Add ${String(count)} ${count === 1 ? "Project" : "Projects"}`;
};

/**
 * The picks and the one press that adds them: a press toggles one path,
 * Add sends the picked repositories and passes on what the Node answered.
 */
const useFoundAdd = (
  addMany: ProjectFind["addMany"],
  repositories: readonly FoundRepository[],
  onAdded: (result: AddedMany) => void,
) => {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const chosen = repositories.filter(({ path }) => picked.has(path));
  const toggle = (path: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  };
  const add = () => {
    if (chosen.length === 0 || adding) return;
    setAdding(true);
    addMany(chosen, (outcome) => {
      setAdding(false);
      setPicked(new Set());
      onAdded(outcome);
    });
  };
  return { add, adding, chosen, picked, toggle };
};

/** What one press adds, in words, and the Add button. */
const FoundFooter = ({
  adding,
  chosen,
  onAdd,
}: {
  readonly adding: boolean;
  readonly chosen: readonly FoundRepository[];
  readonly onAdd: () => void;
}) => (
  <div className="flex flex-col gap-2 px-4 sm:flex-row sm:items-center sm:justify-between">
    <p className={cn(META_TEXT, MUTED)}>
      {addManyPreviewOf(chosen.map(({ name }) => name))}
    </p>
    <ActionButton
      disabled={chosen.length === 0 || adding}
      onClick={onAdd}
      primary
    >
      {addLabelOf(chosen.length, adding)}
    </ActionButton>
  </div>
);

/** The search, the list and the footer of the found repositories. */
const FoundList = ({
  addMany,
  onAdded,
  repositories,
}: {
  readonly addMany: ProjectFind["addMany"];
  readonly onAdded: (result: AddedMany) => void;
  readonly repositories: readonly FoundRepository[];
}) => {
  const [query, setQuery] = useState("");
  const { add, adding, chosen, picked, toggle } = useFoundAdd(
    addMany,
    repositories,
    onAdded,
  );
  return (
    <div className="space-y-3 py-3">
      <div className="px-4">
        <Input
          aria-label="Search the found repositories"
          autoComplete="off"
          className={INPUT}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search"
          value={query}
        />
      </div>
      <div className="max-h-72 overflow-y-auto">
        <ItemList>
          {matchingRepositories(repositories, query).map((repository) => (
            <FoundRow
              key={repository.path}
              onToggle={() => {
                toggle(repository.path);
              }}
              picked={picked.has(repository.path)}
              repository={repository}
            />
          ))}
        </ItemList>
      </div>
      <FoundFooter adding={adding} chosen={chosen} onAdd={add} />
    </div>
  );
};

/** The found list as its read stands: looking, nothing, or the list to pick from. */
const FoundBody = ({
  find: { addMany, found, machine },
  onAdded,
}: {
  readonly find: ProjectFind;
  readonly onAdded: (result: AddedMany) => void;
}) => {
  const where = machine ?? "the Node's machine";
  if (found.status === "none") return null;
  if (found.status === "loading")
    return (
      <p className={cn(META_TEXT, MUTED)} role="status">
        Looking for Git repositories on {where}…
      </p>
    );
  if (found.repositories.length === 0) return null;
  return (
    <Block count={found.repositories.length} title={`Found on ${where}`}>
      <FoundList
        addMany={addMany}
        onAdded={onAdded}
        repositories={found.repositories}
      />
      {found.limited ? (
        <p className={cn("px-4 pb-3", META_TEXT, MUTED)}>
          The search stopped at its time or size bound; type a folder for one it
          missed.
        </p>
      ) : null}
    </Block>
  );
};

/**
 * The Git repositories the Node found on its machine that are no Project
 * yet, newest first: search them, tick the ones to add, and one press adds
 * each as its own Project. What the last press did stays below while the
 * list reads the Node again. It shows nothing where the page cannot ask the
 * Node, or the Node found none.
 */
export const FoundRepositories = ({
  onAdded,
}: {
  readonly onAdded: (result: AddedMany) => void;
}) => <FoundRepositoriesOf find={useProjectFind()} onAdded={onAdded} />;

/** The found repositories over a discovery the caller reads, so one read can serve the sheet's other lists. */
export const FoundRepositoriesOf = ({
  find,
  onAdded,
}: {
  readonly find: ProjectFind;
  readonly onAdded: (result: AddedMany) => void;
}) => {
  const [result, setResult] = useState<AddedMany>();
  return (
    <>
      <FoundBody
        find={find}
        onAdded={(outcome) => {
          setResult(outcome);
          onAdded(outcome);
        }}
      />
      {result === undefined ? null : <Outcome result={result} />}
    </>
  );
};
