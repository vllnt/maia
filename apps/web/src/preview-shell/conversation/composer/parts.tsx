import { CornerDownLeft, Square } from "lucide-react";
import type { ReactNode } from "react";

import type { SendMode } from "../..";

import { type ComposerAction, textToSend } from "./send-intent";

const SIDE_BUTTON =
  "mb-[0.6875rem] inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

const LINE =
  "m-0 px-1 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const SEND_LABELS: Readonly<Record<SendMode, string>> = {
  queue: "Send message",
  steer: "Steer the running turn",
};

/**
 * The lines over the box: who the message goes to ("To: <Session>"), or
 * what a new chat's first message starts ("New Session in <Project>"), and
 * what a command still needs.
 */
export const Lead = ({
  hint,
  target,
  targetIsNew = false,
}: {
  readonly hint?: string;
  readonly target?: ReactNode;
  readonly targetIsNew?: boolean;
}) => (
  <>
    {target === undefined ? null : (
      <p className={LINE}>
        {targetIsNew ? "New Session in " : "To: "}
        <span className="font-[var(--shell-fw-medium)]">{target}</span>
      </p>
    )}
    {hint === undefined ? null : (
      <p className={LINE} role="status">
        {hint}
      </p>
    )}
  </>
);

/** Why the Node would refuse this send now, its own sentence, and a read again. */
export type ComposerRefusal = {
  readonly onRetry: () => void;
  /** The Node's sentence, as it came. */
  readonly reason?: string;
  /** The plain words. */
  readonly text: string;
};

const TRY_AGAIN =
  "rounded-[var(--radius-control)] px-1 font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))] underline underline-offset-2 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]";

/**
 * Over the box while the Node has no room for what the send would start:
 * the plain words with Try again, and the Node's own sentence under them.
 */
export const RefusalLine = ({
  refusal,
}: {
  readonly refusal?: ComposerRefusal;
}) => {
  if (refusal === undefined) return null;
  const { onRetry: handleRetry, reason, text } = refusal;
  return (
    <div className="flex flex-col px-1" role="alert">
      <p className="m-0 flex flex-wrap items-center gap-x-1.5 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--status-failed))]">
        <span>{text}</span>
        <span aria-hidden="true">·</span>
        <button className={TRY_AGAIN} onClick={handleRetry} type="button">
          Try again
        </button>
      </p>
      {reason === undefined ? null : <p className={`${LINE} px-0`}>{reason}</p>}
    </div>
  );
};

/** The round button on the right: sends, or steers when the running turn takes the message live. */
export const ActionButton = ({
  action,
  mode,
  onPress,
}: {
  readonly action: ComposerAction;
  readonly mode: SendMode;
  readonly onPress: () => void;
}) => (
  <button
    aria-label={SEND_LABELS[mode]}
    className={`${SIDE_BUTTON} text-[oklch(var(--shell-text-secondary))] enabled:hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-50`}
    disabled={action === "idle"}
    onClick={onPress}
    type="button"
  >
    <CornerDownLeft aria-hidden="true" className="h-4 w-4" strokeWidth={1.5} />
  </button>
);

/** Stops the running turn: a button of its own, so a send never turns into a Stop under the pointer. */
export const StopButton = ({ onStop }: { readonly onStop: () => void }) => (
  <button
    aria-label="Stop"
    className={`${SIDE_BUTTON} bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-composer-bg))]`}
    onClick={onStop}
    title="Stop the running turn"
    type="button"
  >
    <Square
      aria-hidden="true"
      className="h-3 w-3 fill-current"
      strokeWidth={1.5}
    />
  </button>
);

const MODE_WORDS: Readonly<Record<SendMode, string>> = {
  queue: "Queue",
  steer: "Steer",
};

/** While a turn runs: what Enter does with a message, and the one press that switches it (remembered in this browser). */
export const ModeSwitch = ({
  mode,
  onToggle,
}: {
  readonly mode: SendMode;
  readonly onToggle: () => void;
}) => (
  <button
    aria-label={`Enter ${mode === "queue" ? "queues behind" : "steers"} the running turn. Switch to ${mode === "queue" ? "steer" : "queue"}`}
    aria-pressed={mode === "steer"}
    className="mb-[0.6875rem] inline-flex h-7 shrink-0 items-center rounded-full border border-[oklch(var(--shell-composer-border))] px-2.5 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
    onClick={onToggle}
    type="button"
  >
    {MODE_WORDS[mode]}
  </button>
);

/**
 * The buttons on the right: Send, with the queue or steer switch and Stop
 * beside it while a turn runs, where the page can switch or stop.
 */
export const SendControls = ({
  action,
  draft,
  mode,
  onSend,
  onStop,
  onToggleMode,
  running,
}: {
  readonly action: ComposerAction;
  readonly draft: string;
  readonly mode: SendMode;
  readonly onSend: (text: string, mode?: SendMode) => void;
  readonly onStop?: () => void;
  readonly onToggleMode?: () => void;
  readonly running: boolean;
}) => (
  <>
    {running && onToggleMode !== undefined ? (
      <ModeSwitch mode={mode} onToggle={onToggleMode} />
    ) : null}
    {running && onStop !== undefined ? <StopButton onStop={onStop} /> : null}
    <ActionButton
      action={action}
      mode={mode}
      onPress={() => {
        onSend(textToSend(draft), mode);
      }}
    />
  </>
);
