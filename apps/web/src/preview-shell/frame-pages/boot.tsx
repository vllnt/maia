import { useId, useState } from "react";

import { CopyButton, Input } from "@vllnt/ui";

import type { ShellBoot } from "../frame";

const PANEL = "m-auto flex w-full max-w-md flex-col gap-y-3 px-6";
const LINE_TEXT =
  "text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)] text-[oklch(var(--shell-text-primary))]";
const META =
  "text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]";
const ACTION =
  "min-h-11 rounded-[var(--radius-control)] border border-[oklch(var(--shell-composer-border))] px-3 py-1.5 text-[length:var(--shell-fs-row)] hover:bg-[oklch(var(--shell-row-hover))]";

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
    <label className="flex flex-col gap-y-1" htmlFor={id}>
      <span className={META}>{label}</span>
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
 * address and a one-time code from it. The shell keeps the credential the
 * code redeems; this page never sees it.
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
        <p className={META} role="alert">
          {failure}
        </p>
      )}
      <button
        className={`${ACTION} self-start px-4 disabled:opacity-60`}
        disabled={pending}
        type="submit"
      >
        {pending ? "Pairing…" : "Pair"}
      </button>
    </form>
  );
};

/**
 * A shell's window with no Node: why, in one sentence, Try again (or the
 * pairing form when the shell pairs), and the details a technical person
 * may copy, folded away. The main action is never a command to run.
 */
export const BootPanel = ({
  boot: { details, line, onRetry, pairing },
}: {
  readonly boot: ShellBoot;
}) => (
  <div
    className="flex h-full bg-[oklch(var(--shell-canvas))]"
    data-testid="boot-panel"
  >
    <div className={PANEL}>
      <p className={LINE_TEXT} role="status">
        {line}
      </p>
      {pairing === undefined ? (
        <div className="flex flex-wrap items-center gap-2">
          <button className={ACTION} onClick={onRetry} type="button">
            Try again
          </button>
          <CopyButton label="Copy details" value={details} variant="button" />
        </div>
      ) : (
        <PairForm pairing={pairing} />
      )}
      <details className={META}>
        <summary className="cursor-pointer">Details</summary>
        <pre className="mt-2 whitespace-pre-wrap break-words font-mono">
          {details}
        </pre>
      </details>
    </div>
  </div>
);
