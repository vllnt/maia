"use client";

import { type InputHTMLAttributes, useId } from "react";

import { cn } from "@vllnt/ui";

import { TONE_TEXT } from "../settings";

import { type SecretEntry, useSecretEntry } from "./slot";

const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const FIELD = cn(
  "h-8 w-full rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-2 text-[length:var(--shell-fs-body)] text-[oklch(var(--shell-text-primary))] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]",
);
const SUBMIT =
  "inline-flex h-7 w-fit items-center rounded-[var(--radius-control)] border border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] px-2.5 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-canvas))] outline-none hover:bg-[oklch(var(--shell-text-soft))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))] disabled:cursor-not-allowed disabled:opacity-50";

/** The command that sets a secret at a terminal; the origin is the person's to name. */
export const secretCommandOf = (name: string): string =>
  `maia secret set ${name} --origin <https origin>`;

/** Where this page may not take the value: the Desktop app, or the exact command. */
const ElsewhereHint = ({ name }: { readonly name: string }) => (
  <p className={META}>
    Answer this in the Maia app or with{" "}
    <code className="break-all font-mono text-[oklch(var(--shell-text-primary))]">
      {secretCommandOf(name)}
    </code>{" "}
    on the Node&apos;s machine.
  </p>
);

/** A field of the form at submit, by its `name`; none when the form has no such text field. */
const inputOf = (form: HTMLFormElement, name: string) => {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement ? field : undefined;
};

/** A field's text at submit, trimmed; none when empty. */
const textOf = (form: HTMLFormElement, name: string): string | undefined => {
  const value = inputOf(form, name)?.value.trim() ?? "";
  return value === "" ? undefined : value;
};

/**
 * The masked field. It has no `name`, so a submit the page did not handle
 * would carry no value anywhere.
 */
const valueFieldOf = (form: HTMLFormElement) => {
  const field = form.querySelector('input[type="password"]');
  return field instanceof HTMLInputElement ? field : undefined;
};

/**
 * Reads the request and the value from the form, and empties the value
 * field at once: the value leaves the page's hands as an argument alone.
 * None while a required field is empty.
 */
const takeFrom = (form: HTMLFormElement, name: string) => {
  const field = valueFieldOf(form);
  const origin = textOf(form, "origin");
  const header = textOf(form, "header");
  if (field === undefined || origin === undefined || field.value === "") return;
  const value = field.value;
  field.value = "";
  return {
    ask: { ...(header === undefined ? {} : { header }), name, origin },
    value,
  };
};

/** One labelled field; the browser never fills or checks the spelling of any of them. */
const Field = ({
  label,
  ...input
}: InputHTMLAttributes<HTMLInputElement> & {
  readonly id: string;
  readonly label: string;
}) => (
  <>
    <label className={META} htmlFor={input.id}>
      {label}
    </label>
    <input autoComplete="off" className={FIELD} spellCheck={false} {...input} />
  </>
);

/**
 * The masked value, the one origin it may reach, and the header it goes in.
 * A masked field holds one line and no length cap: the Node refuses a
 * value over its limit rather than the browser cutting it short.
 */
const Fields = ({ name }: { readonly name: string }) => {
  const id = useId();
  return (
    <>
      <Field
        aria-describedby={`${id}-value-hint`}
        autoComplete="new-password"
        id={`${id}-value`}
        label={`Value of ${name}`}
        required
        type="password"
      />
      <p className={META} id={`${id}-value-hint`}>
        One line, up to 2,048 characters. A key file of several lines takes{" "}
        <code className="font-mono">maia secret set</code> at a terminal.
      </p>
      <Field
        id={`${id}-origin`}
        inputMode="url"
        label="Sent to this https origin alone"
        name="origin"
        placeholder="https://api.example.com"
        required
        type="url"
      />
      <Field
        id={`${id}-header`}
        label="In the header (optional, authorization by default)"
        name="header"
        placeholder="authorization"
        type="text"
      />
    </>
  );
};

/** This form's part of the page's one entry: another name's set leaves it idle, though no two run at once. */
const stateFor = ({ name, state }: SecretEntry, asked: string) =>
  name === asked || state.status === "running" ? state : undefined;

/**
 * The form, with a masked value field the page never holds: React does not
 * control it, a submit reads it once and empties it at once, and the set's
 * program alone gets the value. The origin and header are not secret. The
 * receipt shows apart from the form, since the request leaves once set.
 */
const EntryForm = ({
  entry,
  name,
}: {
  readonly entry: SecretEntry;
  readonly name: string;
}) => {
  const { reset, set } = entry;
  const state = stateFor(entry, name) ?? { status: "idle" };
  if (state.status === "done")
    return (
      <p className={META} role="status">
        {name} is set.
      </p>
    );
  return (
    <form
      aria-label={`Set the secret ${name}`}
      autoComplete="off"
      className="flex flex-col gap-y-2"
      onChange={() => {
        if (state.status === "failed") reset();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        const taken = takeFrom(event.currentTarget, name);
        if (taken !== undefined) set(taken.ask, taken.value);
      }}
    >
      <Fields name={name} />
      {state.status === "failed" ? (
        <>
          <p className={cn(META, TONE_TEXT.broken)} role="alert">
            {state.text}
          </p>
          <p className={META}>
            Or set it at a terminal, with <code>--workspace</code> and{" "}
            <code>--project</code> to name the Sessions that may use it:{" "}
            <code className="break-all font-mono">{secretCommandOf(name)}</code>
          </p>
        </>
      ) : null}
      <button
        className={SUBMIT}
        disabled={state.status === "running"}
        type="submit"
      >
        {state.status === "running" ? "Setting…" : "Set the secret"}
      </button>
    </form>
  );
};

/**
 * The answer to a Session's request for a secret: a masked form where this
 * page may take the value (the Desktop app, on its own machine's Node),
 * the CLI command everywhere else.
 */
export const SecretAnswer = ({ name }: { readonly name: string }) => {
  const entry = useSecretEntry();
  return entry === undefined ? (
    <ElsewhereHint name={name} />
  ) : (
    <EntryForm entry={entry} name={name} />
  );
};
