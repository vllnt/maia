import { type ReactNode, useMemo, useState } from "react";

import type {
  AgentChange,
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
  LocalNodeClient,
} from "@maiaos/sdk";
import { Effect } from "effect";

import {
  busyText,
  type PreviewConfirmRun,
  type PreviewConfirmState,
  usePreviewConfirm,
} from "../../../command/index.js";
import { type Fault, readOnce, useHost } from "../../../host/index.js";
import { Loading, useLoaded } from "../../../records/index.js";
import { Meta, Moment } from "../../../screens/index.js";

import {
  type ChangeRow,
  changeRows,
  emptyPersona,
  type FieldErrors,
  HARNESSES,
  instructionBytes,
  MAX_INSTRUCTION_BYTES,
  type PersonaForm,
  personaOf,
  type PersonaTarget,
  validatePersona,
} from "./persona-draft.js";

type ChangeState = PreviewConfirmState<
  AgentsChangePreviewResult,
  AgentsChangeConfirmResult
>;

type FailedState = Extract<ChangeState, { readonly status: "failed" }>;

type Change = (change: Partial<PersonaForm>) => void;

const NO_ERRORS: FieldErrors = {};

const FIX_FIELDS = "Fix the marked fields, then preview again.";

/** Words for the Node's codes, whether the command classes a refusal as `invalid` or as `unknown`. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  configuration_invalid:
    "The Node refused these settings. Check that the harness is set up on this Node, then preview again.",
};

const ACTOR_FAULT_TEXT: Readonly<Record<Fault, string>> = {
  denied:
    "This session may not read who it acts as, so it cannot change Agents.",
  not_found:
    "The Node holds no record of who this session acts as, so Agents cannot be changed here.",
  offline:
    "The Node did not say who this session acts as. Agents can be changed when it answers.",
  unavailable:
    "This Node does not say who a session acts as (context.show), so Agents cannot be changed here yet.",
};

type Mode = PersonaTarget["kind"];

const failureText = (mode: Mode, failure: FailedState): string => {
  switch (failure.reason) {
    case "busy":
      return busyText(failure);
    case "conflict":
      if (failure.stage === "confirm")
        return "The preview expired or the Agent changed. Preview again.";
      return mode === "create"
        ? "The Project is gone. Go back to Agents and pick it again."
        : "The Agent changed or is disabled. Go back to Agents and open it again.";
    case "denied":
      return mode === "create"
        ? "This session may not create Agents."
        : "This session may not change Agents.";
    case "invalid":
      return (
        CODE_TEXT[failure.code] ??
        "The Node refused this Agent. Check its fields."
      );
    case "offline":
      if (failure.stage === "preview")
        return "The Node did not answer. Try again.";
      return mode === "create"
        ? "The Node did not answer, so the Agent may already exist. Try again to find out."
        : "The Node did not answer, so the change may already be saved. Try again to find out.";
    case "unavailable":
      return "This Node does not offer Agent changes yet.";
    case "unknown":
      return (
        (failure.code === undefined ? undefined : CODE_TEXT[failure.code]) ??
        "The Node could not save the Agent."
      );
  }
};

/** The preview the command holds: after a preview, during its confirmation, and after a confirmation the Node did not answer. */
const heldPreview = (
  state: ChangeState,
): AgentsChangePreviewResult | undefined =>
  state.status === "previewed" ||
  state.status === "confirming" ||
  state.status === "failed"
    ? state.preview
    : undefined;

const statusText = (
  mode: Mode,
  state: ChangeState,
  invalidFields: boolean,
): string => {
  switch (state.status) {
    case "confirming":
      return mode === "create" ? "Creating the Agent…" : "Saving the changes…";
    case "done": {
      const { name } = state.receipt.agent.spec;
      return mode === "create"
        ? `Created ${name}.`
        : `Saved ${name} as revision ${state.receipt.agent.revision}.`;
    }
    case "failed":
      return invalidFields ? FIX_FIELDS : failureText(mode, state);
    case "idle":
      return invalidFields ? FIX_FIELDS : "";
    case "previewed":
      return mode === "create"
        ? "Preview ready. Review it, then create the Agent."
        : "Preview ready. Review it, then save the changes.";
    case "previewing":
      return "Asking the Node for a preview…";
  }
};

/**
 * The two requests of an Agent change: the preview of a create or a revision,
 * then the confirmation that sends back what the preview bound.
 */
export const personaChangeRun = (
  client: LocalNodeClient,
): PreviewConfirmRun<
  AgentChange,
  AgentsChangePreviewResult,
  AgentsChangeConfirmResult
> => ({
  confirm: (_change, preview, { commandId, options }) =>
    client.confirmAgentChange(
      {
        change: preview.change,
        commandId,
        inputDigest: preview.inputDigest,
        proof: preview.proof,
      },
      options,
    ),
  preview: (change, { commandId, options }) =>
    client.previewAgentChange({ change, commandId }, options),
});

/** Ref callback: focuses an element as it mounts, so the keyboard follows the screen when the form and its preview swap. */
export const focusOnMount = (
  node: null | { readonly focus: () => void },
): void => {
  node?.focus();
};

/** What ties a control to its hint and error. */
const controlOf = (id: string, error?: string, hint?: string) => {
  const described = [
    hint === undefined ? undefined : `${id}-hint`,
    error === undefined ? undefined : `${id}-error`,
  ].filter((part) => part !== undefined);
  return {
    "aria-describedby":
      described.length === 0 ? undefined : described.join(" "),
    "aria-invalid": error !== undefined,
    id,
  };
};

const Field = ({
  children,
  error,
  hint,
  id,
  label,
}: {
  readonly children: ReactNode;
  readonly error?: string;
  readonly hint?: string;
  readonly id: string;
  readonly label: string;
}) => (
  <div className="persona-field">
    <label htmlFor={id}>{label}</label>
    {children}
    {hint === undefined ? null : (
      <p className="persona-hint" id={`${id}-hint`}>
        {hint}
      </p>
    )}
    {error === undefined ? null : (
      <p className="persona-error" id={`${id}-error`}>
        {error}
      </p>
    )}
  </div>
);

const PersonaInputs = ({
  errors,
  form,
  onChange,
}: {
  readonly errors: FieldErrors;
  readonly form: PersonaForm;
  readonly onChange: Change;
}) => {
  const hint = `${String(instructionBytes(form.instruction))} of ${String(MAX_INSTRUCTION_BYTES)} bytes.`;
  return (
    <>
      <Field error={errors.name} id="persona-name" label="Name">
        <input
          {...controlOf("persona-name", errors.name)}
          autoComplete="off"
          onChange={(event) => {
            onChange({ name: event.currentTarget.value });
          }}
          ref={focusOnMount}
          required
          type="text"
          value={form.name}
        />
      </Field>
      <Field
        error={errors.instruction}
        hint={hint}
        id="persona-instruction"
        label="Instruction"
      >
        <textarea
          {...controlOf("persona-instruction", errors.instruction, hint)}
          onChange={(event) => {
            onChange({ instruction: event.currentTarget.value });
          }}
          required
          rows={10}
          value={form.instruction}
        />
      </Field>
      <Field error={errors.harness} id="persona-harness" label="Harness">
        <select
          {...controlOf("persona-harness", errors.harness)}
          onChange={(event) => {
            const harness = HARNESSES.find(
              (candidate) => candidate === event.currentTarget.value,
            );
            if (harness !== undefined) onChange({ harness });
          }}
          value={form.harness}
        >
          {HARNESSES.map((harness) => (
            <option key={harness} value={harness}>
              {harness}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
};

const PersonaFields = ({
  busy,
  errors,
  form,
  onCancel,
  onChange,
  onPreview,
}: {
  readonly busy: boolean;
  readonly errors: FieldErrors;
  readonly form: PersonaForm;
  readonly onCancel: () => void;
  readonly onChange: Change;
  readonly onPreview: () => void;
}) => (
  <form
    className="persona-form"
    noValidate
    onSubmit={(event) => {
      event.preventDefault();
      onPreview();
    }}
  >
    <fieldset className="persona-group" disabled={busy}>
      <legend className="visually-hidden">Persona</legend>
      <PersonaInputs errors={errors} form={form} onChange={onChange} />
    </fieldset>
    <div className="persona-actions">
      <button disabled={busy} type="submit">
        Preview
      </button>
      <button disabled={busy} onClick={onCancel} type="button">
        Cancel
      </button>
    </div>
  </form>
);

const Value = ({
  label,
  text,
}: {
  readonly label: string;
  readonly text: string;
}) => (
  <div className="persona-value">
    <span className="persona-value-label">{label}</span>
    <pre className="persona-text">{text}</pre>
  </div>
);

const ChangeList = ({ rows }: { readonly rows: readonly ChangeRow[] }) => (
  <ul aria-label="Changes" className="persona-changes">
    {rows.map(({ changed, current, label, next }) => (
      <li data-changed={changed} key={label}>
        <p className="persona-field-name">{label}</p>
        {changed && current !== undefined ? (
          <Value label="Current" text={current} />
        ) : null}
        <Value label={changed ? "New" : "Unchanged"} text={next} />
      </li>
    ))}
  </ul>
);

const PreviewPanel = ({
  mode,
  onBack,
  onConfirm,
  onRetry,
  preview,
  state,
}: {
  readonly mode: Mode;
  readonly onBack: () => void;
  readonly onConfirm: () => void;
  readonly onRetry: () => void;
  readonly preview: AgentsChangePreviewResult;
  readonly state: ChangeState;
}) => {
  const busy = state.status === "confirming";
  return (
    <section
      aria-labelledby="persona-preview-title"
      className="persona-preview"
    >
      <h3 id="persona-preview-title" ref={focusOnMount} tabIndex={-1}>
        Preview
      </h3>
      <Meta
        items={[
          ["Agent ID", preview.agentId],
          ...(preview.current === undefined
            ? []
            : ([["Revision", preview.current.revision]] as const)),
          ["Expires", <Moment iso={preview.expiresAt} key="expires" />],
        ]}
      />
      <ChangeList rows={changeRows(preview)} />
      <div className="persona-actions">
        {state.status === "failed" ? (
          <button onClick={onRetry} type="button">
            Try again
          </button>
        ) : (
          <button disabled={busy} onClick={onConfirm} type="button">
            {mode === "create" ? "Create Agent" : "Save changes"}
          </button>
        )}
        <button disabled={busy} onClick={onBack} type="button">
          Back to edit
        </button>
      </div>
    </section>
  );
};

/** What the persona form needs to draw its fields and the state of its command. */
export type PersonaViewProps = {
  readonly errors: FieldErrors;
  readonly form: PersonaForm;
  readonly mode: Mode;
  readonly onBack: () => void;
  readonly onChange: Change;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
  readonly onPreview: () => void;
  readonly onRetry: () => void;
  readonly state: ChangeState;
};

const Stage = ({
  errors,
  form,
  mode,
  onBack,
  onChange,
  onClose,
  onConfirm,
  onPreview,
  onRetry,
  state,
}: PersonaViewProps) => {
  const preview = heldPreview(state);
  if (state.status === "done")
    return (
      <div className="persona-actions">
        <button onClick={onClose} type="button">
          Back to Agents
        </button>
      </div>
    );
  if (preview !== undefined)
    return (
      <PreviewPanel
        mode={mode}
        onBack={onBack}
        onConfirm={onConfirm}
        onRetry={onRetry}
        preview={preview}
        state={state}
      />
    );
  return (
    <PersonaFields
      busy={state.status === "previewing"}
      errors={errors}
      form={form}
      onCancel={onClose}
      onChange={onChange}
      onPreview={onPreview}
    />
  );
};

/**
 * The form, the Node's preview or the saved Agent, by the state of the
 * command, with one polite status line that words each change. It renders and
 * nothing else: the caller holds the form and the command.
 */
export const PersonaView = (props: PersonaViewProps) => (
  <>
    <Stage {...props} />
    <p
      aria-live="polite"
      className="persona-status"
      data-status={props.state.status}
      role="status"
    >
      {statusText(
        props.mode,
        props.state,
        Object.keys(props.errors).length > 0,
      )}
    </p>
  </>
);

const PersonaChange = ({
  actorId,
  onClose,
  target,
}: {
  readonly actorId: string;
  readonly onClose: () => void;
  readonly target: PersonaTarget;
}) => {
  const { client } = useHost();
  const change = usePreviewConfirm(personaChangeRun(client));
  const [form, setForm] = useState<PersonaForm>(() =>
    target.kind === "revise" ? personaOf(target.agent.spec) : emptyPersona(),
  );
  const [attempted, setAttempted] = useState(false);
  const checked = validatePersona(form, { actorId, target });
  return (
    <section aria-labelledby="persona-title" className="persona">
      <h2 id="persona-title">
        {target.kind === "create"
          ? "New Agent"
          : `Edit persona of ${target.agent.spec.name}`}
      </h2>
      <PersonaView
        errors={attempted && !checked.ok ? checked.errors : NO_ERRORS}
        form={form}
        mode={target.kind}
        onBack={() => {
          change.reset();
        }}
        onChange={(edit) => {
          setForm((current) => ({ ...current, ...edit }));
        }}
        onClose={onClose}
        onConfirm={() => {
          change.confirm();
        }}
        onPreview={() => {
          setAttempted(true);
          if (checked.ok) change.start(checked.change);
        }}
        onRetry={() => {
          change.retry();
        }}
        state={change.state}
      />
    </section>
  );
};

/** Reads who this session acts as: the actor an Agent change must name as accountable. */
export const actorRead = (
  client: LocalNodeClient,
): Effect.Effect<string, Fault> =>
  readOnce((options) => client.showCurrentContext({}, options)).pipe(
    Effect.map(({ actorId }) => actorId),
  );

/** Why the form is not offered: the Node did not say who this session acts as. */
export const ActorFault = ({
  fault,
  onClose,
}: {
  readonly fault: Fault;
  readonly onClose: () => void;
}) => (
  <>
    <p className="notice" data-state={fault} role="status">
      {ACTOR_FAULT_TEXT[fault]}
    </p>
    <button onClick={onClose} type="button">
      Back to Agents
    </button>
  </>
);

/**
 * Creates an Agent or revises the persona of one: the form, the Node's
 * preview and the confirmation. The Node requires the accountable actor to be
 * the one making the change, so the editor asks the Node who this session
 * acts as (`context.show`) before it shows the form, and shows why when the
 * Node does not say.
 */
export const PersonaEditor = ({
  onClose,
  target,
}: {
  readonly onClose: () => void;
  readonly target: PersonaTarget;
}) => {
  const { client } = useHost();
  const read = useMemo(() => actorRead(client), [client]);
  const actor = useLoaded(read);
  if (actor.status === "loading") return <Loading what="your identity" />;
  if (actor.status !== "ready")
    return <ActorFault fault={actor.status} onClose={onClose} />;
  return (
    <PersonaChange actorId={actor.value} onClose={onClose} target={target} />
  );
};
