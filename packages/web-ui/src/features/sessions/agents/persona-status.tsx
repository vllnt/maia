import type {
  AgentChange,
  AgentsChangeConfirmResult,
  AgentsChangePreviewResult,
  LocalNodeClient,
} from "@maiaos/sdk";
import type { ReactNode } from "react";

import {
  busyText,
  type PreviewConfirmRun,
  type PreviewConfirmState,
} from "../../../command/index.js";
import type { Fault } from "../../../host/index.js";

import {
  type FieldErrors,
  HARNESSES,
  instructionBytes,
  MAX_INSTRUCTION_BYTES,
  type PersonaForm,
  type PersonaTarget,
} from "./persona-draft/index.js";

export type ChangeState = PreviewConfirmState<
  AgentsChangePreviewResult,
  AgentsChangeConfirmResult
>;

type FailedState = Extract<ChangeState, { readonly status: "failed" }>;

export type Change = (change: Partial<PersonaForm>) => void;

export const NO_ERRORS: FieldErrors = {};

const FIX_FIELDS = "Fix the marked fields, then preview again.";

/** Words for the Node's codes, whether the command classes a refusal as `invalid` or as `unknown`. */
const CODE_TEXT: Readonly<Record<string, string>> = {
  configuration_invalid:
    "The Node refused these settings. Check that the harness is set up on this Node, then preview again.",
};

export const ACTOR_FAULT_TEXT: Readonly<Record<Fault, string>> = {
  denied:
    "This session may not read who it acts as, so it cannot change Agents.",
  not_found:
    "The Node holds no record of who this session acts as, so Agents cannot be changed here.",
  offline:
    "The Node did not say who this session acts as. Agents can be changed when it answers.",
  unavailable:
    "This Node does not say who a session acts as (context.show), so Agents cannot be changed here yet.",
};

export type Mode = PersonaTarget["kind"];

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
export const heldPreview = (
  state: ChangeState,
): AgentsChangePreviewResult | undefined =>
  state.status === "previewed" ||
  state.status === "confirming" ||
  state.status === "failed"
    ? state.preview
    : undefined;

export const statusText = (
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

export const PersonaFields = ({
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
