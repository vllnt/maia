import { Button } from "@vllnt/ui";
import {
  CornerDownLeft,
  Gauge,
  LoaderCircle,
  Play,
  Square,
} from "lucide-react";
import type { ReactNode } from "react";

import type { SendMode } from "../..";

import type { ComposerAction } from "./send-intent";

const SIDE_BUTTON =
  "mb-1 inline-flex size-11 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] md:mb-[0.6875rem] md:size-7";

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

const ACTIONS = {
  idle: { icon: CornerDownLeft, off: true },
  limited: { icon: Gauge, label: "Usage limit reached", off: true },
  resume: { icon: Play, label: "Resume", title: "Resume the Session" },
  resuming: {
    busy: true,
    icon: LoaderCircle,
    label: "Resuming Session",
    off: true,
  },
  send: { icon: CornerDownLeft },
  sending: {
    busy: true,
    icon: LoaderCircle,
    label: "Sending message",
    off: true,
  },
  stop: { icon: Square, label: "Stop", title: "Stop the running turn" },
  stopping: { busy: true, icon: LoaderCircle, label: "Stopping", off: true },
} satisfies Readonly<
  Record<
    ComposerAction,
    {
      readonly busy?: boolean;
      readonly icon: typeof Square;
      readonly label?: string;
      readonly off?: boolean;
      readonly title?: string;
    }
  >
>;

/** The one action inside the message box. A new action takes a new click. */
export const ActionButton = ({
  action,
  mode,
  onPress,
}: {
  readonly action: ComposerAction;
  readonly mode: SendMode;
  readonly onPress: () => void;
}) => {
  const spec = ACTIONS[action];
  const Icon = spec.icon;
  const busy = "busy" in spec;
  const label = "label" in spec ? spec.label : SEND_LABELS[mode];
  const color =
    action === "stop" || action === "resume"
      ? "bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-composer-bg))]"
      : "text-[oklch(var(--shell-text-secondary))] enabled:hover:bg-[oklch(var(--shell-row-hover))]";
  return (
    <Button
      aria-busy={busy || undefined}
      aria-label={label}
      className={`${SIDE_BUTTON} ${color} disabled:opacity-50`}
      disabled={"off" in spec}
      key={action}
      onClick={(event) => {
        if (event.detail <= 1) onPress();
      }}
      title={"title" in spec ? spec.title : label}
      type="button"
      variant="unstyled"
    >
      <Icon
        aria-hidden="true"
        className={busy ? "size-4 motion-safe:animate-spin" : "size-4"}
        strokeWidth={1.5}
      />
    </Button>
  );
};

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
