"use client";

import { type SyntheticEvent, useId, useState } from "react";

import {
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@vllnt/ui";

import { CommandLine } from "../onboarding";
import {
  ActionButton,
  DIALOG,
  DIALOG_TEXT,
  INPUT,
  Item,
  MEDIUM,
  META_TEXT,
  nextFreeName,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  TONE_TEXT,
} from "../settings";

import {
  DEFAULT_KEY_ENV,
  type GatewayErrors,
  gatewayErrors,
  stdinCommand,
} from "./form";
import {
  type GatewayAdd,
  type GatewayAddHook,
  type GatewayAsk,
  useGatewayAddHook,
} from "./slot";

const LEAD =
  "An OpenAI- or Anthropic-compatible gateway at its own base URL, such as a CLI proxy on the Node's machine.";
const REFUSAL = cn(META_TEXT, TONE_TEXT.broken);
const KEY_FIELD = "apiKey";
const NO_KEY = "Enter the gateway's API key.";

/** One labelled input, trimmed as typed, with its hint or, once submitted, its problem. */
const Field = ({
  error,
  hint,
  id,
  label,
  onChange,
  value,
}: {
  readonly error?: string;
  readonly hint?: string;
  readonly id: string;
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly value: string;
}) => {
  const note = error ?? hint;
  return (
    <div className="space-y-1.5">
      <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor={id}>
        {label}
      </Label>
      <Input
        aria-describedby={note === undefined ? undefined : `${id}-note`}
        aria-invalid={error !== undefined}
        autoCapitalize="off"
        autoComplete="off"
        className={cn(INPUT, "w-full")}
        id={id}
        onChange={(event) => {
          onChange(event.target.value.trim());
        }}
        spellCheck={false}
        value={value}
      />
      {note === undefined ? null : (
        <p
          className={error === undefined ? cn(META_TEXT, SECONDARY) : REFUSAL}
          id={`${id}-note`}
          role={error === undefined ? undefined : "alert"}
        >
          {note}
        </p>
      )}
    </div>
  );
};

/**
 * The key itself, masked, on the Desktop's page of its own machine's Node
 * alone (D-356). React holds no value for this field: the key stays in the
 * input until submit reads it, and `onInput` tells the form the person typed.
 */
const KeyField = ({
  error,
  id,
  onInput,
}: {
  readonly error?: string;
  readonly id: string;
  readonly onInput: () => void;
}) => (
  <div className="space-y-1.5">
    <Label className={cn(ROW_TEXT, SECONDARY)} htmlFor={id}>
      API key
    </Label>
    <Input
      aria-describedby={error === undefined ? undefined : `${id}-note`}
      aria-invalid={error !== undefined}
      autoCapitalize="off"
      autoComplete="off"
      className={cn(INPUT, "w-full")}
      id={id}
      name={KEY_FIELD}
      onChange={onInput}
      spellCheck={false}
      type="password"
    />
    {error === undefined ? null : (
      <p className={REFUSAL} id={`${id}-note`} role="alert">
        {error}
      </p>
    )}
  </div>
);

const keyInputOf = (form: HTMLFormElement) => {
  const field = form.elements.namedItem(KEY_FIELD);
  return field instanceof HTMLInputElement ? field : undefined;
};

/** Whether the form's masked field holds a key, read without taking it. */
const holdsKey = (form: HTMLFormElement) =>
  (keyInputOf(form)?.value.trim() ?? "") !== "";

/** The key the form's masked field holds at submit: read once, the field emptied at once, and kept nowhere. */
const takeKey = (form: HTMLFormElement) => {
  const field = keyInputOf(form);
  const value = field?.value.trim() ?? "";
  if (field !== undefined) field.value = "";
  return value;
};

/** Where the key lives, and the command for what the page leaves to the Node's machine. */
const KeyNote = ({
  takesKey,
  values,
}: {
  readonly takesKey: boolean;
  readonly values: Values;
}) => (
  <div className={cn("space-y-2", META_TEXT, SECONDARY)}>
    {takesKey ? (
      <p>
        The Node keeps the key in its own secret store, and this page keeps it
        nowhere. To add a remote gateway, run this at a terminal on the
        Node&apos;s machine:
      </p>
    ) : (
      <p>
        The Node reads the key from this variable in its own environment each
        time it launches a Session on the gateway, and never copies it. This
        page never takes the key. To give the key itself, or to add a remote
        gateway, run this at a terminal on the Node&apos;s machine:
      </p>
    )}
    <CommandLine command={stdinCommand(values.name, values.baseUrl)} />
  </div>
);

type Values = Required<GatewayAsk>;

/** What goes to the Node beside the key: the variable alone where the page takes no key. */
const askOf = (values: Values, takesKey: boolean): GatewayAsk =>
  takesKey ? { baseUrl: values.baseUrl, name: values.name } : values;

/** The form's fields, each with its problem once submitted: the key's own field, or its variable's. */
const Fields = ({
  errors,
  id,
  keyMissing,
  onChange,
  onKeyInput,
  takesKey,
  values,
}: {
  readonly errors?: GatewayErrors;
  readonly id: string;
  readonly keyMissing: boolean;
  readonly onChange: (key: keyof Values, value: string) => void;
  readonly onKeyInput: () => void;
  readonly takesKey: boolean;
  readonly values: Values;
}) => {
  const field = (key: keyof Values, label: string, hint?: string) => (
    <Field
      error={errors?.[key]}
      hint={hint}
      id={`${id}-${key}`}
      label={label}
      onChange={(value) => {
        onChange(key, value);
      }}
      value={values[key]}
    />
  );
  return (
    <div className="my-4 space-y-4">
      {field("name", "Name")}
      {field(
        "baseUrl",
        "Base URL",
        "http or https on the Node's loopback, such as http://127.0.0.1:8080. Leave '/v1' out; Maia adds it.",
      )}
      {takesKey ? (
        <KeyField
          {...(keyMissing ? { error: NO_KEY } : {})}
          id={`${id}-apiKey`}
          onInput={onKeyInput}
        />
      ) : (
        field("apiKeyEnv", "Key variable")
      )}
      <KeyNote takesKey={takesKey} values={values} />
    </div>
  );
};

/**
 * The dialog's form: the name, the base URL, and the key's variable, or the
 * key itself where the page may take it (D-356).
 */
export const GatewayForm = ({
  flow,
  onCancel,
  suggested,
  taken,
}: {
  readonly flow: GatewayAdd;
  readonly onCancel: () => void;
  readonly suggested: string;
  readonly taken: ReadonlySet<string>;
}) => {
  const id = useId();
  const takesKey = flow.takesKey === true;
  const [values, setValues] = useState<Values>({
    apiKeyEnv: DEFAULT_KEY_ENV,
    baseUrl: "",
    name: suggested,
  });
  const [keyMissing, setKeyMissing] = useState(false);
  const [touched, setTouched] = useState(false);
  const ask = askOf(values, takesKey);
  const errors = gatewayErrors(ask, taken);
  const running = flow.state.status === "running";
  const submit = (event: SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const missing = takesKey && !holdsKey(form);
    setTouched(true);
    setKeyMissing(missing);
    if (running || missing || Object.values(errors).some(Boolean)) return;
    if (takesKey) flow.add(ask, takeKey(form));
    else flow.add(ask);
  };
  return (
    <form noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Add a gateway</DialogTitle>
        <DialogDescription className={DIALOG_TEXT}>{LEAD}</DialogDescription>
      </DialogHeader>
      <Fields
        {...(touched ? { errors } : {})}
        id={id}
        keyMissing={keyMissing}
        onChange={(key, value) => {
          setValues((current) => ({ ...current, [key]: value }));
        }}
        onKeyInput={() => {
          setKeyMissing(false);
        }}
        takesKey={takesKey}
        values={values}
      />
      {flow.state.status === "failed" ? (
        <p className={cn("mb-4", REFUSAL)} role="alert">
          {flow.state.text}
        </p>
      ) : null}
      <DialogFooter className="gap-2">
        <ActionButton onClick={onCancel}>Cancel</ActionButton>
        <ActionButton disabled={running} primary submit>
          {running ? "Adding…" : "Add gateway"}
        </ActionButton>
      </DialogFooter>
    </form>
  );
};

/** The live row's action: the button, the Node's receipt or a refusal that came after the dialog closed, and the dialog. */
const LiveAdd = ({
  hook,
  suggested,
  taken,
}: {
  readonly hook: GatewayAddHook;
  readonly suggested: string;
  readonly taken: ReadonlySet<string>;
}) => {
  const flow = hook();
  const [open, setOpen] = useState(false);
  const { state } = flow;
  return (
    <>
      <ActionButton
        disabled={state.status === "running"}
        onClick={() => {
          flow.reset();
          setOpen(true);
        }}
      >
        Add a gateway
      </ActionButton>
      {state.status === "done" ? (
        <p className={cn(META_TEXT, SECONDARY)} role="status">
          {state.value}
        </p>
      ) : null}
      {state.status === "failed" && !open ? (
        <p className={REFUSAL} role="alert">
          {state.text}
        </p>
      ) : null}
      <Dialog
        onOpenChange={setOpen}
        open={open ? state.status !== "done" : false}
      >
        <DialogContent className={DIALOG}>
          <GatewayForm
            flow={flow}
            onCancel={() => {
              setOpen(false);
            }}
            suggested={suggested}
            taken={taken}
          />
        </DialogContent>
      </Dialog>
    </>
  );
};

/** Adding a gateway account: the dialog on a live page, the terminal command elsewhere. */
export const GatewayItem = ({
  taken,
}: {
  readonly taken: ReadonlySet<string>;
}) => {
  const hook = useGatewayAddHook();
  const suggested = nextFreeName("gateway", taken);
  return (
    <Item className="space-y-2">
      <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>Add a gateway</p>
      <p className={cn(META_TEXT, SECONDARY)}>
        {LEAD}
        {hook === undefined
          ? " Add one at a terminal on the Node's machine:"
          : null}
      </p>
      {hook === undefined ? (
        <CommandLine command={stdinCommand(suggested, "")} />
      ) : (
        <LiveAdd hook={hook} suggested={suggested} taken={taken} />
      )}
    </Item>
  );
};
