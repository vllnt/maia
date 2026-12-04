"use client";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@vllnt/ui";

import type { ForkState } from "./tools";

import type { SwitchTarget } from "..";

export type ForkDialogProps = {
  readonly fork: ForkState;
  /** Asks the Node for a fresh preview of the same fork or switch, after an offer expired. */
  readonly onAskAgain: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  /** Opens the new Session; absent while the Node has not listed it yet. */
  readonly onOpen?: (sessionId: string) => void;
};

const FOOT = "gap-y-2 sm:gap-x-2";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** The UTC time a proof expires, so a render never depends on the reader's zone. */
const timeOf = (instant: string) => `${instant.slice(11, 16)} UTC`;

const FORK_WORDS = {
  act: "Fork Session",
  asking: "Asking the Node what the fork would do…",
  done: "Forked",
  going: "Forking…",
  noun: "fork",
  open: "Open the fork",
  past: "forked",
  title: "Fork this Session",
};

const SWITCH_WORDS: typeof FORK_WORDS = {
  act: "Switch Session",
  asking: "Asking the Node what the switch would do…",
  done: "Switched",
  going: "Switching…",
  noun: "switch",
  open: "Open the new Session",
  past: "switched",
  title: "Switch this Session",
};

/** Where a fork state stands on a switch; absent on a fork. */
const targetIn = (fork: ForkState): SwitchTarget | undefined => {
  switch (fork.status) {
    case "confirming":
    case "expired":
    case "ready":
      return fork.preview.target;
    case "failed":
    case "forked":
    case "previewing":
      return fork.target;
    case "idle":
      return undefined;
  }
};

/** The words for a fork, or for a switch when the state names a target. */
const wordsOf = (fork: ForkState) =>
  targetIn(fork) === undefined ? FORK_WORDS : SWITCH_WORDS;

/** Where a switch goes, in the dialog's words. */
const destinationOf = (target: SwitchTarget) =>
  "executor" in target
    ? `the executor ${target.executor}`
    : `the model ${target.model}`;

type ReadyPreview = Extract<ForkState, { status: "ready" }>["preview"];

/** Where the new Session starts in this conversation, and what it sends first. */
const startOf = ({ resend, target, turnId = "unknown" }: ReadyPreview) => {
  if (target !== undefined)
    return `A new Session starts on ${destinationOf(target)} with this conversation handed over as context.`;
  if (resend === undefined)
    return `A new Session starts with this conversation up to turn ${turnId}, handed over as context.`;
  const sent =
    resend === "retry"
      ? "that turn's prompt again"
      : "your edited prompt in place of that turn's";
  return `A new Session starts with this conversation before turn ${turnId}, handed over as context, and sends ${sent}.`;
};

/** What the ready dialog says the Node will do. */
const readyTextOf = (preview: ReadyPreview) =>
  `${startOf(preview)} This Session keeps its history and worktree. The Node holds this offer until ${timeOf(preview.validUntil)}.`;

/** What the dialog says at each step of a fork or a switch. */
export const forkTextOf = (fork: ForkState): string => {
  const words = wordsOf(fork);
  switch (fork.status) {
    case "confirming":
      return `${words.going} Closing this window does not stop the ${words.noun}; it opens again with the Node's answer.`;
    case "expired":
      return `The Node's offer ended at ${timeOf(fork.preview.validUntil)}, so nothing was sent and nothing ${words.past}. Ask again for a fresh offer.`;
    case "failed":
      return fork.text;
    case "forked":
      return `${words.done}. Receipt ${fork.receiptId}.`;
    case "idle":
      return "";
    case "previewing":
      return words.asking;
    case "ready":
      return readyTextOf(fork.preview);
  }
};

/** The dialog's buttons at each step: "Fork Session" once the preview is ready, never before. */
export const ForkActions = ({
  fork,
  onAskAgain,
  onCancel,
  onConfirm,
  onOpen,
}: ForkDialogProps) => {
  const words = wordsOf(fork);
  switch (fork.status) {
    case "expired":
      return (
        <DialogFooter className={FOOT}>
          <Button onClick={onCancel} variant="outline">
            Cancel
          </Button>
          <Button onClick={onAskAgain}>Ask again</Button>
        </DialogFooter>
      );
    case "confirming":
      return (
        <DialogFooter className={FOOT}>
          <Button onClick={onCancel} variant="outline">
            {`Close; the ${words.noun} goes on`}
          </Button>
        </DialogFooter>
      );
    case "forked":
      return (
        <DialogFooter className={FOOT}>
          <Button onClick={onCancel} variant="outline">
            Close
          </Button>
          <Button
            disabled={onOpen === undefined}
            onClick={() => {
              onOpen?.(fork.sessionId);
            }}
            title={
              onOpen === undefined
                ? "Waiting for the Node to list the new Session"
                : undefined
            }
          >
            {words.open}
          </Button>
        </DialogFooter>
      );
    case "ready":
      return (
        <DialogFooter className={FOOT}>
          <Button onClick={onCancel} variant="outline">
            Cancel
          </Button>
          <Button onClick={onConfirm}>{words.act}</Button>
        </DialogFooter>
      );
    case "failed":
    case "idle":
    case "previewing":
      return (
        <DialogFooter className={FOOT}>
          <Button onClick={onCancel} variant="outline">
            {fork.status === "failed" ? "Close" : "Cancel"}
          </Button>
        </DialogFooter>
      );
  }
};

/**
 * Forks a Session at a turn (its prompt again or edited for a retry or an
 * edit), or switches it to another executor or model, in three steps the person sees: the Node's preview, an explicit
 * "Fork Session" or "Switch Session", then the receipt and a way to the new
 * Session. Nothing changes before the person confirms.
 */
export const ForkDialog = (props: ForkDialogProps) => {
  const { fork, onCancel } = props;
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      open={fork.status !== "idle"}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{wordsOf(fork).title}</DialogTitle>
          <DialogDescription>{forkTextOf(fork)}</DialogDescription>
        </DialogHeader>
        {fork.status === "ready" && fork.preview.checkpoint !== undefined ? (
          <p className={META}>
            The fork&apos;s worktree starts at{" "}
            {fork.preview.checkpoint.slice(0, 12)}.
          </p>
        ) : null}
        <ForkActions {...props} />
      </DialogContent>
    </Dialog>
  );
};
