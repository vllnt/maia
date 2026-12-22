"use client";

import { type SyntheticEvent, useState } from "react";

import {
  isVendorExecutorId,
  MAX_AGENT_INSTRUCTION_BYTES,
} from "@maiaos/protocol";
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@vllnt/ui";

import type { PickerExecutor } from "../..";
import { TOOL_GROUPS } from "../../conversation";
import { FlowDialog, FlowOutcome } from "../../node-flow";

import { agentChange } from "./actions";
import type { AgentDraft } from "./model";
import { BUTTON, FOCUS, META, PRIMARY } from "./parts";
import {
  draftErrorsOf,
  MAX_AGENT_NAME_CHARACTERS,
  withExecutor,
} from "./rules";

const FIELD = cn(
  "w-full rounded-[0.5rem] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-3 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--shell-text-primary))] placeholder:text-[oklch(var(--shell-text-placeholder))]",
  FOCUS,
);
const LABEL =
  "text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-secondary))]";
const ERROR =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--status-failed))]";

/** The first executor's defaults: what a fresh draft runs on. */
export const blankDraftOf = (
  executors: readonly PickerExecutor[],
): AgentDraft => {
  const first = executors[0];
  const blank: AgentDraft = { executor: "", instruction: "", name: "" };
  return first === undefined ? blank : withExecutor(blank, first);
};

/** Select options from plain values, capitalised. */
const words = (values: readonly string[]) =>
  values.map((value) => ({
    label: value.charAt(0).toUpperCase() + value.slice(1),
    value,
  }));

const Choice = ({
  id,
  label,
  onChange,
  options,
  value,
}: {
  readonly id: string;
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly options: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  readonly value?: string;
}) =>
  options.length === 0 ? null : (
    <div className="flex min-w-0 flex-1 flex-col gap-y-1.5">
      <span className={LABEL} id={id}>
        {label}
      </span>
      <Select onValueChange={onChange} value={value ?? ""}>
        <SelectTrigger aria-labelledby={id} className={cn(FIELD, "h-9")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

/**
 * Executor and effort, each offered from the executor's own options, then
 * the tool set (`ToolSetFields`). A model needs its gateway Connection on
 * the Agent, which this form cannot name yet, so the Agent runs on the
 * executor's default model.
 */
export const SetupFields = ({
  draft,
  executors,
  mcpServers,
  onChange,
}: {
  readonly draft: AgentDraft;
  readonly executors: readonly PickerExecutor[];
  readonly mcpServers: readonly string[];
  readonly onChange: (draft: AgentDraft) => void;
}) => {
  const executor = executors.find(({ id }) => id === draft.executor);
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Choice
          id="agent-executor"
          label="Executor"
          onChange={(id) => {
            const next = executors.find((option) => option.id === id);
            if (next !== undefined) onChange(withExecutor(draft, next));
          }}
          options={executors.map(({ id, label }) => ({ label, value: id }))}
          value={draft.executor}
        />
        <Choice
          id="agent-effort"
          label="Effort"
          onChange={(effort) => {
            onChange({ ...draft, effort });
          }}
          options={words(executor?.efforts ?? [])}
          value={draft.effort}
        />
      </div>
      <ToolSetFields
        draft={draft}
        mcpServers={mcpServers}
        onChange={onChange}
      />
    </>
  );
};

const CHIP = cn(
  "rounded-md border border-[oklch(var(--shell-composer-border))] px-2 py-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] aria-pressed:bg-[oklch(var(--shell-row-hover))] aria-pressed:font-[var(--shell-fw-semibold)] aria-pressed:text-[oklch(var(--shell-text-primary))]",
  FOCUS,
);

/** One value of a set, or the set without it; an empty set leaves the draft. */
const toggled = (
  draft: AgentDraft,
  key: "mcpServers" | "tools",
  value: string,
): AgentDraft => {
  const { [key]: before = [], ...rest } = draft;
  const after = before.includes(value)
    ? before.filter((each) => each !== value)
    : [...before, value];
  return after.length === 0 ? rest : { ...rest, [key]: after };
};

/** A labelled row of toggle chips, one per value; none when there is nothing to pick. */
const Chips = ({
  chosen = [],
  hint,
  label,
  onToggle,
  values,
}: {
  readonly chosen?: readonly string[];
  readonly hint: string;
  readonly label: string;
  readonly onToggle: (value: string) => void;
  readonly values: readonly string[];
}) =>
  values.length === 0 ? null : (
    <fieldset className="flex flex-col gap-y-1.5">
      <legend className={LABEL}>{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {values.map((value) => (
          <button
            aria-pressed={chosen.includes(value)}
            className={CHIP}
            key={value}
            onClick={() => {
              onToggle(value);
            }}
            type="button"
          >
            {value}
          </button>
        ))}
      </div>
      <span className={META}>{hint}</span>
    </fieldset>
  );

/**
 * The tool groups and MCP servers the Agent's Sessions start with; the rest
 * stay loadable on demand. MCP servers show for Claude Code and Codex alone.
 */
const ToolSetFields = ({
  draft,
  mcpServers,
  onChange,
}: {
  readonly draft: AgentDraft;
  readonly mcpServers: readonly string[];
  readonly onChange: (draft: AgentDraft) => void;
}) => (
  <>
    <Chips
      {...(draft.tools === undefined ? {} : { chosen: draft.tools })}
      hint="None picked: the Node's own set."
      label="Tools"
      onToggle={(value) => {
        onChange(toggled(draft, "tools", value));
      }}
      values={TOOL_GROUPS}
    />
    <Chips
      {...(draft.mcpServers === undefined ? {} : { chosen: draft.mcpServers })}
      hint="Claude Code and Codex only."
      label="MCP servers"
      onToggle={(value) => {
        onChange(toggled(draft, "mcpServers", value));
      }}
      values={isVendorExecutorId(draft.executor) ? mcpServers : []}
    />
  </>
);

/** Name and instruction, with the protocol's bounds and the error under each. */
export const TextFields = ({
  draft,
  errors,
  onChange,
}: {
  readonly draft: AgentDraft;
  readonly errors: Partial<Record<string, string>>;
  readonly onChange: (draft: AgentDraft) => void;
}) => (
  <>
    <label className="flex flex-col gap-y-1.5">
      <span className={LABEL}>Name</span>
      <input
        aria-invalid={errors.name !== undefined}
        className={cn(FIELD, "h-9")}
        maxLength={MAX_AGENT_NAME_CHARACTERS}
        onChange={(event) => {
          onChange({ ...draft, name: event.target.value });
        }}
        placeholder="Release manager"
        value={draft.name}
      />
      {errors.name === undefined ? null : (
        <span className={ERROR}>{errors.name}</span>
      )}
    </label>
    <label className="flex flex-col gap-y-1.5">
      <span className={LABEL}>Instruction</span>
      <textarea
        aria-invalid={errors.instruction !== undefined}
        className={cn(FIELD, "min-h-32 py-2")}
        onChange={(event) => {
          onChange({ ...draft, instruction: event.target.value });
        }}
        placeholder="What the Agent does, what it may change and when it asks first."
        value={draft.instruction}
      />
      <span className={cn(META, "tabular-nums")}>
        {`${String(new TextEncoder().encode(draft.instruction).byteLength)} / ${String(MAX_AGENT_INSTRUCTION_BYTES)} bytes`}
      </span>
      {errors.instruction === undefined ? null : (
        <span className={ERROR}>{errors.instruction}</span>
      )}
    </label>
  </>
);

/**
 * "New Agent" in a drawer: name, instruction, executor and effort, in one
 * Project (the Node keeps each Agent in one Project; a Workspace-wide Agent
 * has no operation yet). Create asks the Node for a preview; the dialog
 * repeats it, and the Node's receipt shows in the drawer. The errors show
 * after the first Create, so an empty form starts quiet.
 */
export const NewAgentSheet = ({
  executors,
  mcpServers = [],
  onOpenChange,
  open,
  projectId,
  projects,
}: {
  readonly executors: readonly PickerExecutor[];
  /** The MCP servers the Node registered, by name. */
  readonly mcpServers?: readonly string[];
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  /** The Project it starts in; the first one when absent. */
  readonly projectId?: string;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
}) => {
  const flow = agentChange.useChange();
  const [draft, setDraft] = useState(() => blankDraftOf(executors));
  const [tried, setTried] = useState(false);
  const [picked, setPicked] = useState(projectId);
  const target = projects.find(({ id }) => id === picked) ?? projects[0];
  const errors = tried ? draftErrorsOf(draft, executors) : {};
  const handleSubmit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTried(true);
    if (target === undefined) return;
    if (Object.keys(draftErrorsOf(draft, executors)).length > 0) return;
    flow.ask({ draft, kind: "create", projectId: target.id });
  };
  const handleConfirm = () => {
    flow.onConfirm();
    setDraft(blankDraftOf(executors));
    setTried(false);
  };
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        className="flex w-full flex-col gap-y-5 overflow-y-auto border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-6 sm:max-w-[30rem]"
        side="right"
      >
        <SheetHeading />
        <form className="flex flex-col gap-y-4" onSubmit={handleSubmit}>
          <TextFields draft={draft} errors={errors} onChange={setDraft} />
          <ProjectChoice
            onChange={setPicked}
            projects={projects}
            value={target?.id}
          />
          <SetupFields
            draft={draft}
            executors={executors}
            mcpServers={mcpServers}
            onChange={setDraft}
          />
          <FlowOutcome state={flow.state} />
          <FormButtons
            disabled={target === undefined}
            onCancel={() => {
              onOpenChange(false);
            }}
            step={flow.state.step}
          />
        </form>
        <FlowDialog
          controls={{ ...flow, onConfirm: handleConfirm }}
          label="Create Agent"
        />
      </SheetContent>
    </Sheet>
  );
};

const SheetHeading = () => (
  <div className="flex flex-col gap-y-1">
    <SheetTitle className="text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]">
      New Agent
    </SheetTitle>
    <SheetDescription className={META}>
      A teammate you chat with and can give Routines. It works in one Project.
    </SheetDescription>
  </div>
);

/** The Project the Agent will work in. */
const ProjectChoice = ({
  onChange,
  projects,
  value,
}: {
  readonly onChange: (projectId: string) => void;
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly value?: string;
}) =>
  projects.length === 0 ? (
    <p className={ERROR}>Add a Project first: an Agent works in one.</p>
  ) : (
    <Choice
      id="agent-project"
      label="Works in"
      onChange={onChange}
      options={projects.map(({ id, name }) => ({ label: name, value: id }))}
      {...(value === undefined ? {} : { value })}
    />
  );

/** Cancel and Create Agent, at the form's end; a preview or a confirmation in flight holds the button. */
const FormButtons = ({
  disabled,
  onCancel,
  step,
}: {
  readonly disabled: boolean;
  readonly onCancel: () => void;
  /** The Node flow's step. */
  readonly step: string;
}) => {
  const busy = step === "previewing" || step === "confirming";
  return (
    <div className="flex justify-end gap-x-2 pt-2">
      <button className={BUTTON} onClick={onCancel} type="button">
        Close
      </button>
      <button className={PRIMARY} disabled={busy || disabled} type="submit">
        {busy ? "Asking the Node…" : "Create Agent…"}
      </button>
    </div>
  );
};
