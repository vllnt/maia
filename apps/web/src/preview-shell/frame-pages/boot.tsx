import { useId, useState } from "react";

import { cn, Input } from "@vllnt/ui";

import type { BootLine, ShellBoot } from "../frame";
import { CommandLine } from "../onboarding";

const PANEL = "m-auto flex w-full max-w-md flex-col gap-y-3 px-6";
const TITLE =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const LINE =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";
const ACTION =
  "self-start rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-3 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

const Lines = ({ steps }: { readonly steps: readonly BootLine[] }) => (
  <ol className="flex flex-col gap-y-2">
    {steps.map(({ command, does }) => (
      <li className="flex flex-col gap-y-1" key={command}>
        <CommandLine command={command} />
        <span className={LINE}>{does}</span>
      </li>
    ))}
  </ol>
);

/** The lines that start a Node: one to read first, the lines to copy, and more folded under them. */
const BootLines = ({
  action,
}: {
  readonly action: NonNullable<ShellBoot["action"]>;
}) => (
  <>
    {action.lead === undefined ? null : <p className={LINE}>{action.lead}</p>}
    <Lines steps={action.steps} />
    {action.note === undefined ? null : <p className={LINE}>{action.note}</p>}
    {action.fold === undefined ? null : (
      <details className={cn(LINE, "flex flex-col gap-y-2")}>
        <summary className="cursor-pointer">{action.fold.label}</summary>
        <Lines steps={action.fold.steps} />
      </details>
    )}
  </>
);

const FIELD = "flex flex-col gap-y-1";

/** One labelled field of the pairing form, sized for a finger. */
const PairField = ({
  label,
  onChange,
  secret = false,
  value,
}: {
  readonly label: string;
  readonly onChange: (value: string) => void;
  readonly secret?: boolean;
  readonly value: string;
}) => {
  const id = useId();
  return (
    <label className={FIELD} htmlFor={id}>
      <span className={LINE}>{label}</span>
      <Input
        autoCapitalize="none"
        autoComplete={secret ? "one-time-code" : "off"}
        autoCorrect="off"
        className="min-h-11"
        id={id}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        required
        spellCheck={false}
        {...(secret
          ? { type: "password" }
          : { inputMode: "url", placeholder: "http://192.0.2.10:4449" })}
        value={value}
      />
    </label>
  );
};

/**
 * The pairing form of a shell that reaches its Node by pairing: the Node's
 * address and the one-time code `maia node pair` printed. The shell keeps the
 * credential the code redeems; this page never sees it.
 */
const PairForm = ({
  pairing: { failure, onPair, pending },
}: {
  readonly pairing: NonNullable<ShellBoot["pairing"]>;
}) => {
  const [origin, setOrigin] = useState("");
  const [code, setCode] = useState("");
  return (
    <form
      aria-busy={pending}
      className="flex flex-col gap-y-3"
      data-testid="pair-form"
      onSubmit={(event) => {
        event.preventDefault();
        onPair({ code: code.trim(), origin: origin.trim() });
      }}
    >
      <PairField label="Node address" onChange={setOrigin} value={origin} />
      <PairField label="Pairing code" onChange={setCode} secret value={code} />
      {failure === undefined ? null : (
        <p className={LINE} role="alert">
          {failure}
        </p>
      )}
      <button
        className={cn(ACTION, "min-h-11 px-4 disabled:opacity-60")}
        disabled={pending}
        type="submit"
      >
        {pending ? "Pairing…" : "Pair"}
      </button>
    </form>
  );
};

/**
 * A shell's window with no Node yet: why, the lines that start one, and
 * Retry, or the pairing form when the shell pairs. The shell picks the lines
 * by what it offers; this page shows them as given.
 */
export const BootPanel = ({
  boot: { action, line, onRetry, pairing, title },
}: {
  readonly boot: ShellBoot;
}) => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="boot-panel"
  >
    <div className={PANEL}>
      <h1 className={TITLE}>{title}</h1>
      <p className={LINE} role="status">
        {line}
      </p>
      {action === undefined ? null : <BootLines action={action} />}
      {pairing === undefined ? (
        <button className={ACTION} onClick={onRetry} type="button">
          Retry
        </button>
      ) : (
        <PairForm pairing={pairing} />
      )}
    </div>
  </div>
);
