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
  "An OpenAI- or Anthropic-compatible API at its own base URL, such as a CLI proxy on this machine.";

type FieldSpec = {
  readonly hint?: string;
  readonly key: keyof GatewayAsk;
  readonly label: string;
  readonly placeholder?: string;
};

const FIELDS: readonly FieldSpec[] = [
  {
    hint: "Lower-case letters, digits and dashes.",
    key: "name",
    label: "Name",
  },
  {
    hint: "https, or http to a loopback host. Leave '/v1' out; Maia adds it.",
    key: "baseUrl",
    label: "Base URL",
    placeholder: "https://gateway.example.com",
  },
  { key: "apiKeyEnv", label: "Key variable" },
];

/** One labelled input with its hint, or its problem once the person submitted. */
const TextField = ({
  error,
  field: { hint, key, label, placeholder },
  onChange,
  value,
}: {
  readonly error?: string;
  readonly field: FieldSpec;
  readonly onChange: (key: keyof GatewayAsk, value: string) => void;
  readonly value: string;
}) => {
  const id = `${useId()}-${key}`;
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
        inputMode={key === "baseUrl" ? "url" : "text"}
        onChange={(event) => {
          onChange(key, event.target.value);
        }}
        placeholder={placeholder}
        spellCheck={false}
        value={value}
      />
      {note === undefined ? null : (
        <p
          className={cn(
            META_TEXT,
            error === undefined ? SECONDARY : TONE_TEXT.broken,
          )}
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
 * The add-a-gateway fields: name, base URL and the Node variable that holds
 * the key, never the key itself (D-356), then the command that takes the
 * key on the Node's machine instead.
 */
export const GatewayFields = ({
  errors,
  onChange,
  values,
}: {
  /** The problems to show: none until the person submits once. */
  readonly errors: GatewayErrors;
  readonly onChange: (key: keyof GatewayAsk, value: string) => void;
  readonly values: GatewayAsk;
}) => (
  <div className="my-4 space-y-4">
    {FIELDS.map((field) => (
      <TextField
        {...(errors[field.key] === undefined
          ? {}
          : { error: errors[field.key] })}
        field={field}
        key={field.key}
        onChange={onChange}
        value={values[field.key]}
      />
    ))}
    <div className={cn("space-y-2", META_TEXT, SECONDARY)}>
      <p>
        The Node reads the key from this variable in its own environment each
        time it launches a Session on the gateway, and never copies it. This
        page never takes the key.
      </p>
      <p>
        To give the key itself, run this at a terminal on the Node&apos;s
        machine and paste the key there:
      </p>
      <CommandLine command={stdinCommand(values.name, values.baseUrl)} />
    </div>
  </div>
);

/** The dialog's form: the fields, the Node's refusal in words, Cancel and Add. */
const GatewayForm = ({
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
  const [values, setValues] = useState<GatewayAsk>({
    apiKeyEnv: DEFAULT_KEY_ENV,
    baseUrl: "",
    name: suggested,
  });
  const [touched, setTouched] = useState(false);
  const errors = gatewayErrors(values, taken);
  const running = flow.state.status === "running";
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    setTouched(true);
    if (Object.keys(errors).length === 0 && !running) flow.add(values);
  };
  return (
    <form noValidate onSubmit={submit}>
      <DialogHeader>
        <DialogTitle>Add a gateway</DialogTitle>
        <DialogDescription className={DIALOG_TEXT}>{LEAD}</DialogDescription>
      </DialogHeader>
      <GatewayFields
        errors={touched ? errors : {}}
        onChange={(key, value) => {
          setValues((current) => ({ ...current, [key]: value.trim() }));
        }}
        values={values}
      />
      {flow.state.status === "failed" ? (
        <p className={cn("mb-4", META_TEXT, TONE_TEXT.broken)} role="alert">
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

/** The live row: a button that opens the form, and the Node's receipt once it stored the gateway. */
const LiveGatewayItem = ({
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
  const added = flow.state.status === "done";
  return (
    <Item className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>Add a gateway</p>
          <p className={cn(META_TEXT, SECONDARY)}>{LEAD}</p>
        </div>
        <ActionButton
          onClick={() => {
            flow.reset();
            setOpen(true);
          }}
        >
          Add a gateway
        </ActionButton>
      </div>
      {flow.state.status === "done" ? (
        <p className={cn(META_TEXT, SECONDARY)} role="status">
          {flow.state.value}
        </p>
      ) : null}
      <Dialog onOpenChange={setOpen} open={open ? !added : false}>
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
    </Item>
  );
};

/**
 * Adding a gateway account: a form where the page talks to a Node, or the
 * terminal command alone where it cannot add one.
 */
export const GatewayItem = ({
  taken,
}: {
  readonly taken: ReadonlySet<string>;
}) => {
  const hook = useGatewayAddHook();
  const suggested = nextFreeName("gateway", taken);
  if (hook !== undefined)
    return <LiveGatewayItem hook={hook} suggested={suggested} taken={taken} />;
  return (
    <Item className="space-y-2">
      <p className={cn(ROW_TEXT, MEDIUM, PRIMARY)}>Add a gateway</p>
      <p className={cn(META_TEXT, SECONDARY)}>
        {LEAD} Add one at a terminal on the Node&apos;s machine:
      </p>
      <CommandLine command={stdinCommand(suggested, "")} />
    </Item>
  );
};
