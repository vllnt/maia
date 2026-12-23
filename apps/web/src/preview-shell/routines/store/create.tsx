"use client";

import { type ComponentProps, type SyntheticEvent, useState } from "react";

import {
  cn,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@vllnt/ui";

import { FlowDialog, FlowOutcome } from "../../node-flow";
import { ActionButton, META_TEXT, SECONDARY } from "../../settings";
import { TONE_TEXT } from "../../settings";
import { type CreatedRoutine, routineCreate } from "../model";
import {
  draftOf,
  draftProblemOf,
  type DraftRunner,
  localTimezoneOf,
  type Runners,
} from "../model";

import {
  MoreFields,
  ProjectField,
  RunnerField,
  ScheduleFields,
  TextFields,
} from "./fields";
import { type Named, ROW } from "./inputs";

/** Who runs each fire, by name, for the review. */
export const runnerLabelOf = (
  runner: DraftRunner | undefined,
  { agents, executors }: Runners,
): string => {
  if (runner === undefined) return "";
  if (runner.kind === "agent")
    return (
      agents.find(({ id }) => id === runner.agentId)?.name ?? runner.agentId
    );
  return `a new ${executors.find(({ id }) => id === runner.executor)?.label ?? runner.executor} Session`;
};

/** The New Routine form of a page: open or not, and what opens the new Routine. */
export type RoutineCreating = {
  /** The executors a Routine may start a new Session on. */
  readonly executors: Runners["executors"];
  readonly onCreated: (created: CreatedRoutine) => void;
  /** Opens or closes the form (the page's address holds whether the form is open). */
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
};

const Heading = () => (
  <div className="flex flex-col gap-y-1">
    <SheetTitle className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
      New Routine
    </SheetTitle>
    <SheetDescription className={cn(META_TEXT, SECONDARY)}>
      Runs an Agent or a new Session on a schedule or an event, in one Project.
    </SheetDescription>
  </div>
);

/** What blocks a preview, the Node's answer, then Close and Create. */
const Footer = ({
  busy,
  onClose,
  problem,
  state,
}: {
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly problem?: string;
  readonly state: ReturnType<typeof routineCreate.useChange>["state"];
}) => (
  <>
    {problem === undefined ? null : (
      <p className={cn(META_TEXT, TONE_TEXT.broken)} role="alert">
        {problem}
      </p>
    )}
    <FlowOutcome state={state} />
    <div className="flex justify-end gap-x-2 pt-2">
      <ActionButton onClick={onClose}>Close</ActionButton>
      <ActionButton disabled={busy} primary submit>
        {busy ? "Asking the Node…" : "Create Routine…"}
      </ActionButton>
    </div>
  </>
);

/** The form's first draft, in the page's Project when the Node lists it. */
const firstDraftOf = (
  runners: Runners,
  projects: readonly Named[],
  projectId?: string,
) =>
  draftOf({
    ...runners,
    timezone: localTimezoneOf(),
    ...(projectId !== undefined && projects.some(({ id }) => id === projectId)
      ? { projectId }
      : {}),
  });

/**
 * "New Routine" in a drawer (the whole screen on a phone): name, prompt,
 * Project, who runs it and its schedule, with the rest under More. Create
 * asks the Node for a preview; the dialog repeats what it would create and
 * its next fires; confirming creates it and opens it. The Node's refusal
 * shows in plain words, its own words folded under them.
 */
const SheetBody = ({
  agents,
  creating: { executors, onCreated, onOpenChange, open },
  projectId,
  projects,
}: {
  readonly agents: Runners["agents"];
  readonly creating: RoutineCreating;
  /** The Project the page belongs to: it starts picked. At the Workspace's level the person picks one. */
  readonly projectId?: string;
  readonly projects: readonly Named[];
}) => {
  const runners = { agents, executors };
  const flow = routineCreate.useChange();
  const [draft, setDraft] = useState(() =>
    firstDraftOf(runners, projects, projectId),
  );
  const [tried, setTried] = useState(false);
  const problem = tried ? draftProblemOf(draft) : undefined;
  const handleSubmit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTried(true);
    if (draftProblemOf(draft) !== undefined) return;
    const project = projects.find(({ id }) => id === draft.projectId);
    flow.ask({
      draft,
      labels: {
        project: project?.name ?? draft.projectId,
        runner: runnerLabelOf(draft.runner, runners),
      },
      open: onCreated,
    });
  };
  const fields = { draft, onChange: setDraft, projects, runners };
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="flex h-full w-full flex-col gap-y-5 overflow-y-auto border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-4 sm:max-w-[32rem] sm:p-6"
        side="right"
      >
        <Heading />
        <form
          aria-label="New Routine"
          className="flex flex-col gap-y-4"
          noValidate
          onSubmit={handleSubmit}
        >
          <TextFields {...fields} />
          <div className={ROW}>
            <ProjectField {...fields} />
            <RunnerField {...fields} />
          </div>
          <ScheduleFields {...fields} />
          <MoreFields {...fields} />
          <Footer
            busy={
              flow.state.step === "previewing" ||
              flow.state.step === "confirming"
            }
            onClose={() => {
              onOpenChange(false);
            }}
            state={flow.state}
            {...(problem === undefined ? {} : { problem })}
          />
        </form>
        <FlowDialog controls={flow} label="Create Routine" />
      </SheetContent>
    </Sheet>
  );
};

/**
 * Its address can open the form before the page connects and before the
 * Node lists the Projects, so it mounts again when each arrives: the first
 * draft then starts in the page's Project with that Project's runner.
 */
export const NewRoutineSheet = (props: ComponentProps<typeof SheetBody>) => (
  <routineCreate.Mount>
    <SheetBody
      key={props.projects.length > 0 ? "listed" : "waiting"}
      {...props}
    />
  </routineCreate.Mount>
);
