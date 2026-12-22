"use client";

import {
  type ComponentProps,
  type ReactNode,
  type SyntheticEvent,
  useId,
  useState,
} from "react";

import {
  cn,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@vllnt/ui";

import { FlowDialog, FlowOutcome } from "../../node-flow";
import {
  ActionButton,
  FOCUS,
  INPUT,
  META_TEXT,
  MUTED,
  SECONDARY,
  SELECT,
} from "../../settings";
import { TONE_TEXT } from "../../settings";
import { type CreatedRoutine, routineCreate } from "../model";
import {
  agentsForProject,
  draftOf,
  draftProblemOf,
  type DraftRunner,
  type DraftScheduleKind,
  draftScheduleWordsOf,
  localTimezoneOf,
  type RoutineDraft,
  type Runners,
  withProject,
} from "../model";

type Named = { readonly id: string; readonly name: string };

const LABEL = cn(META_TEXT, "font-[var(--shell-fw-medium)]", SECONDARY);
const FIELD_INPUT = cn(INPUT, "w-full border");
const FIELD_SELECT = cn(SELECT, "w-full");
const ROW = "flex flex-col gap-3 sm:flex-row";
const CHECK = cn("size-4 accent-[oklch(var(--shell-text-primary))]", FOCUS);

/** A labelled control, with an optional line under it. */
const Labelled = ({
  children,
  hint,
  label,
}: {
  readonly children: (id: string) => ReactNode;
  readonly hint?: string;
  readonly label: string;
}) => {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
      <label className={LABEL} htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint === undefined ? null : (
        <span className={cn(META_TEXT, MUTED)}>{hint}</span>
      )}
    </div>
  );
};

type Edit = {
  readonly draft: RoutineDraft;
  readonly onChange: (draft: RoutineDraft) => void;
};

/** The draft's text fields, each typed as is until the live shell builds the request. */
type TextField =
  | "at"
  | "cron"
  | "event"
  | "everyMinutes"
  | "name"
  | "precheck"
  | "precheckSeconds"
  | "startsAt"
  | "timezone";

/** One text field of the draft, with its label. */
const DraftInput = ({
  draft,
  field,
  hint,
  label,
  mono = false,
  onChange,
  placeholder,
  type = "text",
}: Edit & {
  readonly field: TextField;
  readonly hint?: string;
  readonly label: string;
  readonly mono?: boolean;
  readonly placeholder?: string;
  readonly type?: "datetime-local" | "number" | "text";
}) => (
  <Labelled label={label} {...(hint === undefined ? {} : { hint })}>
    {(id) => (
      <input
        className={cn(FIELD_INPUT, mono && "font-mono")}
        id={id}
        {...(type === "number" ? { inputMode: "numeric", min: 1 } : {})}
        onChange={(event) => {
          onChange({ ...draft, [field]: event.target.value });
        }}
        {...(placeholder === undefined ? {} : { placeholder })}
        spellCheck={false}
        type={type}
        value={draft[field]}
      />
    )}
  </Labelled>
);

/** A checkbox with its words beside it. */
const Check = ({
  checked,
  label,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}) => (
  <label className={cn(META_TEXT, SECONDARY, "flex items-center gap-x-2")}>
    <input
      checked={checked}
      className={CHECK}
      onChange={(event) => {
        onChange(event.target.checked);
      }}
      type="checkbox"
    />
    <span>{label}</span>
  </label>
);

const SCHEDULE_KINDS: readonly {
  readonly label: string;
  readonly value: DraftScheduleKind;
}[] = [
  { label: "On a calendar (cron)", value: "cron" },
  { label: "Every few minutes", value: "interval" },
  { label: "Once", value: "once" },
  { label: "When an event happens", value: "event" },
];

/** A runner as one select value: `agent:<id>` or `executor:<id>`. */
const runnerValueOf = (runner: DraftRunner | undefined) => {
  if (runner === undefined) return "";
  return runner.kind === "agent"
    ? `agent:${runner.agentId}`
    : `executor:${runner.executor}`;
};

const runnerOf = (value: string): DraftRunner | undefined => {
  const [kind, ...rest] = value.split(":");
  const id = rest.join(":");
  if (id === "") return undefined;
  if (kind === "agent") return { agentId: id, kind: "agent" };
  return kind === "executor" ? { executor: id, kind: "executor" } : undefined;
};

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

type FieldsProps = Edit & {
  readonly projects: readonly Named[];
  readonly runners: Runners;
};

/** The Project the Routine runs in; at the Workspace's level it starts unpicked. */
const ProjectField = ({ draft, onChange, projects, runners }: FieldsProps) => (
  <Labelled label="Project">
    {(id) => (
      <select
        className={FIELD_SELECT}
        id={id}
        onChange={(event) => {
          onChange(withProject(draft, event.target.value, runners));
        }}
        required
        value={draft.projectId}
      >
        {draft.projectId === "" ? (
          <option disabled value="">
            Pick a Project
          </option>
        ) : null}
        {projects.map(({ id: projectId, name }) => (
          <option key={projectId} value={projectId}>
            {name}
          </option>
        ))}
      </select>
    )}
  </Labelled>
);

/** Who runs each fire: the Project's Agents first, then a new Session on an executor. */
const RunnerField = ({ draft, onChange, runners }: FieldsProps) => {
  const served = agentsForProject(runners.agents, draft.projectId);
  return (
    <Labelled label="Runs">
      {(id) => (
        <select
          className={FIELD_SELECT}
          id={id}
          onChange={(event) => {
            const runner = runnerOf(event.target.value);
            if (runner !== undefined)
              onChange({
                ...draft,
                mode: runner.kind === "agent" ? draft.mode : "new",
                runner,
              });
          }}
          value={runnerValueOf(draft.runner)}
        >
          {draft.runner === undefined ? (
            <option disabled value="">
              Pick an Agent or executor
            </option>
          ) : null}
          {served.length === 0 ? null : (
            <optgroup label="Agents">
              {served.map(({ id: agentId, name }) => (
                <option key={agentId} value={`agent:${agentId}`}>
                  {name}
                </option>
              ))}
            </optgroup>
          )}
          {runners.executors.length === 0 ? null : (
            <optgroup label="New Session on">
              {runners.executors.map(({ id: executor, label }) => (
                <option key={executor} value={`executor:${executor}`}>
                  {label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      )}
    </Labelled>
  );
};

/** The inputs of the picked schedule kind. */
const KindFields = (edit: Edit) => {
  switch (edit.draft.scheduleKind) {
    case "cron":
      return (
        <div className={ROW}>
          <DraftInput
            {...edit}
            field="cron"
            hint="Minute, hour, day, month, weekday"
            label="Cron"
            mono
          />
          <DraftInput {...edit} field="timezone" label="Time zone" />
        </div>
      );
    case "interval":
      return (
        <DraftInput
          {...edit}
          field="everyMinutes"
          label="Minutes between fires"
          type="number"
        />
      );
    case "once":
      return (
        <DraftInput {...edit} field="at" label="On" type="datetime-local" />
      );
    case "event":
      return (
        <DraftInput
          {...edit}
          field="event"
          hint="The kind of event, as the Node's journal names it"
          label="Event"
          mono
          placeholder="session.completed"
        />
      );
  }
};

/** How it fires: the kind, its inputs and the schedule in words beside them. */
const ScheduleFields = (edit: Edit) => (
  <div className="flex flex-col gap-y-3">
    <Labelled label="Schedule">
      {(id) => (
        <select
          className={FIELD_SELECT}
          id={id}
          onChange={(event) => {
            const kind = SCHEDULE_KINDS.find(
              ({ value }) => value === event.target.value,
            );
            if (kind !== undefined)
              edit.onChange({ ...edit.draft, scheduleKind: kind.value });
          }}
          value={edit.draft.scheduleKind}
        >
          {SCHEDULE_KINDS.map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
    </Labelled>
    <KindFields {...edit} />
    <p
      aria-live="polite"
      className={cn(META_TEXT, SECONDARY)}
      data-testid="routine-schedule-words"
    >
      {draftScheduleWordsOf(edit.draft)}
    </p>
  </div>
);

/** The fields the Node does not need: paused, carry on in the Agent's chat, an interval's start, a precheck. */
const MoreFields = (edit: Edit) => {
  const { draft, onChange } = edit;
  return (
    <details>
      <summary className={cn(LABEL, "w-fit cursor-pointer select-none", FOCUS)}>
        More
      </summary>
      <div className="mt-3 flex flex-col gap-y-3">
        <Check
          checked={draft.paused}
          label="Create it paused: it fires after you resume it"
          onChange={(paused) => {
            onChange({ ...draft, paused });
          }}
        />
        {draft.runner?.kind === "agent" ? (
          <Check
            checked={draft.mode === "continue"}
            label="Carry on in the Agent's chat instead of a new Session each run"
            onChange={(on) => {
              onChange({ ...draft, mode: on ? "continue" : "new" });
            }}
          />
        ) : null}
        {draft.scheduleKind === "interval" ? (
          <DraftInput
            {...edit}
            field="startsAt"
            hint="Empty starts it now"
            label="First fire"
            type="datetime-local"
          />
        ) : null}
        {draft.scheduleKind === "event" ? null : (
          <div className={ROW}>
            <DraftInput
              {...edit}
              field="precheck"
              hint="A script in the Project that decides each run: exit 0 runs it"
              label="Precheck command"
              mono
              placeholder="/bin/sh scripts/precheck.sh"
            />
            <DraftInput
              {...edit}
              field="precheckSeconds"
              label="Seconds it may run"
              type="number"
            />
          </div>
        )}
      </div>
    </details>
  );
};

/** Name and the prompt each fire sends. */
const TextFields = ({ draft, onChange }: Edit) => (
  <>
    <DraftInput
      draft={draft}
      field="name"
      label="Name"
      onChange={onChange}
      placeholder="Nightly triage"
    />
    <Labelled label="Prompt">
      {(id) => (
        <textarea
          className={cn(
            FIELD_INPUT,
            "h-auto min-h-28 py-2 leading-[var(--shell-lh-row)]",
          )}
          id={id}
          onChange={(event) => {
            onChange({ ...draft, prompt: event.target.value });
          }}
          placeholder="What each run asks, as you would write the first message."
          value={draft.prompt}
        />
      )}
    </Labelled>
  </>
);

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
