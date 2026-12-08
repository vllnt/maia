"use client";

import { useMemo, useState } from "react";

import type { GoalShowResult, SessionGoal } from "@maiaos/sdk";
import { Alert, AlertDescription, Button } from "@vllnt/ui";
import type { Effect } from "effect";

import {
  type Connection,
  FAULT_MESSAGES,
  type WriteFailure,
} from "../connection";
import { useCommand, useFollowed } from "../host";

import { readGoal, setGoal, updateGoal } from "./commands";
import {
  draftOf,
  EMPTY_GOAL,
  type GoalDraft,
  readGoalDraft,
  readGoalUpdate,
} from "./draft";
import { GoalFields } from "./fields";

type Version = NonNullable<GoalShowResult["history"]>[number];

/** What Save says about a draft with no goal text, for a Session that has none. */
export const TEXT_REQUIRED = "Write the goal to set.";

/** The goal's definition of done: each line, whether a person or the parent marked it done, and its check. */
const DodList = ({ dod }: { readonly dod: SessionGoal["dod"] }) =>
  dod.length === 0 ? null : (
    <ol aria-label="Definition of done" className="space-y-1">
      {dod.map(({ done, line, run, text }) => (
        <li key={line}>
          <span aria-hidden="true">{done === null ? "[ ]" : "[x]"}</span>{" "}
          <span className="sr-only">{done === null ? "Open:" : "Done:"}</span>
          {text}
          {run === undefined ? null : (
            <>
              {" "}
              <code className="code-pill">{run}</code>
            </>
          )}
        </li>
      ))}
    </ol>
  );

/** The goal's versions, newest first, with the one the Session works to now named current. */
const History = ({
  current,
  versions,
}: {
  readonly current: number;
  readonly versions: readonly Version[];
}) => (
  <details>
    <summary className="cursor-pointer text-muted-foreground">
      History ({versions.length}{" "}
      {versions.length === 1 ? "version" : "versions"})
    </summary>
    <ol aria-label="Goal history" className="mt-1 space-y-2">
      {versions.map(({ dod, setAt, setBy, text, version }) => (
        <li data-current={version === current} key={version}>
          <p>
            Version {version}
            {version === current ? " · current" : ""}
            <span className="text-muted-foreground">
              {" "}
              · {setAt}
              {setBy === undefined ? "" : ` · ${setBy}`}
            </span>
          </p>
          <p className="whitespace-pre-wrap break-words">{text}</p>
          {dod.length === 0 ? null : (
            <p className="text-muted-foreground">
              {dod.map((line) => line.text).join(" · ")}
            </p>
          )}
        </li>
      ))}
    </ol>
  </details>
);

/** The goal as the Session works to it: its version and state, its text, its lines and its history. */
export const GoalView = ({
  goal,
  history,
}: {
  readonly goal: SessionGoal;
  readonly history: readonly Version[];
}) => (
  <div className="space-y-2" data-testid="session-goal">
    <p className="text-muted-foreground">
      Goal · version {goal.version}
      {goal.state === "active" ? "" : ` · ${goal.state}`}
    </p>
    <p className="whitespace-pre-wrap break-words">{goal.text}</p>
    <DodList dod={goal.dod} />
    {history.length === 0 ? null : (
      <History current={goal.version} versions={history} />
    )}
  </div>
);

/** The edit's form: the fields, then Save and Cancel. */
const GoalEditor = ({
  busy,
  draft,
  onCancel,
  onChange,
  onSave,
  problem,
}: {
  readonly busy: boolean;
  readonly draft: GoalDraft;
  readonly onCancel: () => void;
  readonly onChange: (draft: GoalDraft) => void;
  readonly onSave: () => void;
  readonly problem?: string;
}) => (
  <form
    className="space-y-2"
    noValidate
    onSubmit={(event) => {
      event.preventDefault();
      onSave();
    }}
  >
    <GoalFields
      disabled={busy}
      draft={draft}
      onChange={onChange}
      {...(problem === undefined ? {} : { problem })}
    />
    <div className="flex gap-2">
      <Button disabled={busy} size="sm" type="submit" variant="outline">
        Save goal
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

/** What Save does with a draft: run the program, say why it sends none, or close with nothing to send. */
type Save = {
  readonly problem?: string;
  readonly program?: Effect.Effect<unknown, WriteFailure, Connection>;
};

/** The program Save runs for `draft` over the goal `shown`, or the words for why it sends none. */
export const saveOf = (
  sessionId: string,
  shown: GoalShowResult,
  draft: GoalDraft,
): Save => {
  const reading = readGoalDraft(draft);
  if (reading.status === "invalid") return { problem: reading.problem };
  if (reading.goal === undefined) return { problem: TEXT_REQUIRED };
  if (shown.goal === null) return { program: setGoal(sessionId, reading.goal) };
  const update = readGoalUpdate(shown.goal, reading.goal);
  if (update.status === "invalid") return { problem: update.problem };
  return update.status === "unchanged"
    ? {}
    : {
        program: updateGoal(sessionId, shown.goal.revision, update.update),
      };
};

/**
 * The Session's goal in the Details tab: the current version, its lines with
 * their checks and the versions before it. Set goal or Edit goal opens the
 * fields; Save sends `goal.set`, or `goal.update` at the revision the tab
 * read, and the Node steers a running turn with the new version.
 */
export const GoalSection = ({ sessionId }: { readonly sessionId: string }) => {
  const program = useMemo(() => readGoal(sessionId), [sessionId]);
  const { refresh, state } = useFollowed(program, "offline");
  const command = useCommand<unknown>();
  const [draft, setDraft] = useState<GoalDraft | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  if (state.status === "loading")
    return <p className="text-muted-foreground">Reading the goal…</p>;
  if (state.status === "failed")
    return (
      <p className="text-muted-foreground">{FAULT_MESSAGES[state.fault]}</p>
    );
  const shown = state.value;
  const close = () => {
    setDraft(undefined);
    setProblem(undefined);
    command.reset();
  };
  return (
    <section aria-label="Goal" className="space-y-2">
      {draft === undefined ? (
        <>
          {shown.goal === null ? (
            <p className="text-muted-foreground">Goal: none yet.</p>
          ) : (
            <GoalView goal={shown.goal} history={shown.history ?? []} />
          )}
          <Button
            onClick={() => {
              setDraft(shown.goal === null ? EMPTY_GOAL : draftOf(shown.goal));
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {shown.goal === null ? "Set goal" : "Edit goal"}
          </Button>
        </>
      ) : (
        <GoalEditor
          busy={command.state.status === "running"}
          draft={draft}
          onCancel={close}
          onChange={setDraft}
          onSave={() => {
            const save = saveOf(sessionId, shown, draft);
            setProblem(save.problem);
            if (save.program !== undefined)
              command.run(save.program, () => {
                close();
                refresh();
              });
            else if (save.problem === undefined) close();
          }}
          {...(problem === undefined ? {} : { problem })}
        />
      )}
      {command.state.status === "failed" ? (
        <Alert role="alert" variant="destructive">
          <AlertDescription>{command.state.text}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
};
