import { useMemo, useState } from "react";

import type { AgentsChangePreviewResult, LocalNodeClient } from "@maiaos/sdk";
import { Effect } from "effect";

import { usePreviewConfirm } from "../../../command/index.js";
import { type Fault, readOnce, useHost } from "../../../host/index.js";
import { Loading, useLoaded } from "../../../records/index.js";
import { Meta, Moment } from "../../../screens/index.js";

import {
  type ChangeRow,
  changeRows,
  emptyPersona,
  type FieldErrors,
  type PersonaForm,
  personaOf,
  type PersonaTarget,
  validatePersona,
} from "./persona-draft/index.js";
import {
  ACTOR_FAULT_TEXT,
  type Change,
  type ChangeState,
  focusOnMount,
  heldPreview,
  type Mode,
  NO_ERRORS,
  personaChangeRun,
  PersonaFields,
  statusText,
} from "./persona-status.js";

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
