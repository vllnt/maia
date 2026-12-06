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

import { DEFAULT_KEY_ENV, gatewayErrors, stdinCommand } from "./form";
import {
  type GatewayAdd,
  type GatewayAddHook,
  type GatewayAsk,
  useGatewayAddHook,
} from "./slot";

const LEAD =
  "An OpenAI- or Anthropic-compatible gateway at its own base URL, such as a CLI proxy on the Node's machine.";
const REFUSAL = cn(META_TEXT, TONE_TEXT.broken);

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

/** Where the key lives instead, and the command that takes it, or a remote gateway, on the Node's machine. */
const KeyNote = ({ values }: { readonly values: GatewayAsk }) => (
  <div className={cn("space-y-2", META_TEXT, SECONDARY)}>
    <p>
      The Node reads the key from this variable in its own environment each time
      it launches a Session on the gateway, and never copies it. This page never
      takes the key. To give the key itself, or to add a remote gateway, run
      this at a terminal on the Node&apos;s machine:
    </p>
    <CommandLine command={stdinCommand(values.name, values.baseUrl)} />
  </div>
);

/**
 * The dialog's form: the name, the base URL and the Node variable that
 * holds the key, never the key itself (D-356); the command that takes the
 * key on the Node's machine instead; the Node's refusal; Cancel and Add.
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
  const [values, setValues] = useState<GatewayAsk>({
    apiKeyEnv: DEFAULT_KEY_ENV,
    baseUrl: "",
    name: suggested,
  });
  const [touched, setTouched] = useState(false);
  const errors = gatewayErrors(values, taken);
  const running = flow.state.status === "running";
  const field = (key: keyof GatewayAsk, label: string, hint?: string) => (
    <Field
      error={touched ? errors[key] : undefined}
      hint={hint}
      id={`${id}-${key}`}
      label={label}
      onChange={(value) => {
        setValues((current) => ({ ...current, [key]: value }));
      }}
      value={values[key]}
    />
  );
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
      <div className="my-4 space-y-4">
        {field("name", "Name")}
        {field(
          "baseUrl",
          "Base URL",
          "http or https on the Node's loopback, such as http://127.0.0.1:8080. Leave '/v1' out; Maia adds it.",
        )}
        {field("apiKeyEnv", "Key variable")}
        <KeyNote values={values} />
      </div>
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

/**
 * Adding a gateway account: the dialog where the page talks to a Node, or
 * the terminal command alone where it cannot add one.
 */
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
