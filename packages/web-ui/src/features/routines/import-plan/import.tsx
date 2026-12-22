import { useId, useMemo, useState } from "react";

import { Effect } from "effect";

import { useHost } from "../../../host/index.js";
import { FaultNotice, Loading, useLoaded } from "../../../records/index.js";
import {
  Heading,
  Meta,
  type MetaItem,
  ProjectScope,
} from "../../../screens/index.js";
import type { RoutineDraft } from "../operations/index.js";
import { scheduleLabel } from "../operations/index.js";

import {
  holdsDefinition,
  type LiveRoutine,
  liveRoutines,
  type PlanEntry,
  planOf,
  readChosen,
} from "./import-plan.js";
import { ImportAction } from "./import-row.js";

/** What an import does with a routine file, by what the Project holds under its name: the import control, or why there is none. */
const NameOutcome = ({
  draft,
  live,
}: {
  readonly draft: RoutineDraft;
  readonly live: ReadonlyMap<string, LiveRoutine>;
}) => {
  const held = live.get(draft.name);
  if (held === undefined) return <ImportAction draft={draft} />;
  return holdsDefinition(held, draft) ? (
    <p className="excerpt" data-state="skipped">
      Already on this Node (unchanged)
    </p>
  ) : (
    <p className="notice" data-state="conflict">
      {`A different Routine named ${draft.name} is on this Node; disable it, then import again.`}
    </p>
  );
};

const Plan = ({
  entry,
  live,
}: {
  readonly entry: PlanEntry;
  readonly live: ReadonlyMap<string, LiveRoutine>;
}) => {
  if (entry.kind === "refused")
    return (
      <p className="notice" data-state="refused">
        Cannot import ({entry.refusal.code}): {entry.refusal.message}
      </p>
    );
  const { collect, draft, host, ignored } = entry.mapped;
  const collected: readonly MetaItem[] =
    collect === 0 ? [] : [["Collect commands", String(collect)]];
  const facts: readonly MetaItem[] = [
    ["Schedule", scheduleLabel(draft.schedule)],
    ["Executor", draft.template.executor ?? "Default"],
    ["State", draft.paused === true ? "Paused" : "Active"],
    ["Host", host],
    ["Ignored", ignored.join(", ")],
    ...collected,
  ];
  return (
    <>
      <Meta items={facts} />
      <NameOutcome draft={draft} live={live} />
    </>
  );
};

/**
 * What an import would do with each routine file: its facts and an import
 * control, the reason it cannot import, or the note that the Node already
 * holds its name, with the same definition or with another, and the file stays
 * out of the import.
 */
export const PlanList = ({
  entries,
  live,
}: {
  readonly entries: readonly PlanEntry[];
  /** The Routines the Project already holds, by name. */
  readonly live: ReadonlyMap<string, LiveRoutine>;
}) =>
  entries.length === 0 ? (
    <p className="empty">Select at least one routine .json file.</p>
  ) : (
    <ul aria-label="Import plan" className="records">
      {entries.map((entry) => (
        <li key={entry.file}>
          <h2>{entry.file}</h2>
          <Plan entry={entry} live={live} />
        </li>
      ))}
    </ul>
  );

const ImportPlan = ({
  files,
  projectId,
}: {
  readonly files: readonly File[];
  readonly projectId: string;
}) => {
  const { client, identity } = useHost();
  const { label: nodeLabel } = identity;
  const planned = useMemo(
    () =>
      Effect.flatMap(readChosen(files), (chosen) =>
        planOf(chosen, { nodeLabel, projectId }),
      ),
    [files, nodeLabel, projectId],
  );
  const held = useMemo(
    () => liveRoutines(client, projectId),
    [client, projectId],
  );
  const plan = useLoaded(planned);
  const live = useLoaded(held);
  if (live.status === "loading" || plan.status === "loading")
    return <Loading what="the selected files" />;
  if (live.status !== "ready")
    return (
      <FaultNotice
        fault={live.status}
        unavailable="The Node must serve routine.list."
      />
    );
  return plan.status === "ready" ? (
    <PlanList entries={plan.value} live={live.value} />
  ) : (
    <Loading what="the selected files" />
  );
};

/** The files a person chose, and the number of the choice: a new choice, even of a file with the same name, has a new number. */
export type Selection = {
  readonly files: readonly File[];
  readonly number: number;
};

/** The choice that follows `previous`, of these files. */
export const choose = (
  previous: Selection,
  files: readonly File[],
): Selection => ({ files, number: previous.number + 1 });

const NO_SELECTION: Selection = { files: [], number: 0 };

const ImportFiles = ({ projectId }: { readonly projectId: string }) => {
  const [selection, setSelection] = useState(NO_SELECTION);
  const hint = useId();
  return (
    <>
      <div className="scope">
        <div className="routine-import routine-form">
          <label className="routine-field">
            <span>Routine files</span>
            <input
              accept=".json,.md,.txt"
              aria-describedby={hint}
              multiple
              onChange={(event) => {
                const files = [...(event.currentTarget.files ?? [])];
                setSelection((previous) => choose(previous, files));
              }}
              type="file"
            />
          </label>
          <p className="routine-hint" id={hint}>
            Select each routine .json file and the prompt files it names. Each
            file is read in this browser; a routine goes to the Node when you
            start its import.
          </p>
        </div>
      </div>
      {selection.files.length > 0 && (
        <ImportPlan
          files={selection.files}
          key={selection.number}
          projectId={projectId}
        />
      )}
    </>
  );
};

/**
 * The Import routines screen: pick a Project, select routine files and their
 * prompt files, read what each would create, and import each routine through a
 * preview and a confirmation.
 */
export const ImportRoutinesScreen = () => (
  <>
    <Heading
      summary="Bring routine files into a Project on this Node."
      title="Import routines"
    />
    <ProjectScope noun="Routines">
      {(projectId) => <ImportFiles key={projectId} projectId={projectId} />}
    </ProjectScope>
  </>
);
