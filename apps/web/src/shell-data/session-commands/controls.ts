import type { Command, CommandState, ConfirmLatch } from "../../host";
import type {
  CommandRequest,
  CommandRun,
  CommandTools,
} from "../../preview-shell/chat-tools";

import { type CommandPreview, doesOf, lineOf } from "./map";
import { confirmAgain, type Confirmed, offerOf, sendOffer } from "./programs";

/** What the person asked to run, on which Session. */
export type Asked = CommandRequest & { readonly sessionId: string };

const IDLE_RUN: CommandRun = { status: "idle" };

/**
 * The run over the composer, from the ask, its preview and its
 * confirmation. The class the preview names wins: a mutating command waits
 * for Run, one that reads shows confirming until its confirmation answers.
 */
export const runOf = (
  asked: Asked | undefined,
  preview: CommandState<CommandPreview>,
  confirm: CommandState<Confirmed>,
): CommandRun => {
  if (asked === undefined) return IDLE_RUN;
  const base = {
    line: lineOf(asked.name, asked.text),
    sessionId: asked.sessionId,
  };
  if (confirm.status === "running") return { ...base, status: "confirming" };
  if (confirm.status === "done")
    return {
      ...base,
      status: confirm.value === "sent" ? "done" : confirm.value,
    };
  if (confirm.status === "failed")
    return { ...base, status: "failed", text: confirm.text };
  if (preview.status === "running") return { ...base, status: "previewing" };
  if (preview.status === "failed")
    return { ...base, status: "failed", text: preview.text };
  if (preview.status === "idle") return IDLE_RUN;
  return preview.value.class === "mutating"
    ? { ...base, does: doesOf(asked.name), status: "ready" }
    : { ...base, status: "confirming" };
};

/**
 * What the presses work on: the ask, its preview and confirmation, and two
 * latches the page renders too late for. `latch` lets one Run through per
 * offer; `starts` lets one run on its way at a time, from its start, Run
 * or Try again until the shown run settles, so a second press before the
 * page renders sends nothing and never drops a sent confirmation's answer.
 */
export type CommandParts = {
  readonly asked?: Asked;
  readonly confirm: Command<Confirmed>;
  readonly latch: ConfirmLatch;
  readonly onConfirmed: () => void;
  readonly preview: Command<CommandPreview>;
  readonly setAsked: (asked: Asked) => void;
  readonly starts: ConfirmLatch;
};

/** The presses over one run, with `start` on a Session the caller names. */
export type CommandPresses = Pick<
  CommandTools,
  "askAgain" | "cancel" | "confirm" | "retry"
> & { readonly start: (asked: Asked) => void };

/** The offer the preview holds, while the ask it answers is there. */
const offered = ({ asked, preview }: CommandParts) =>
  asked === undefined || preview.state.status !== "done"
    ? undefined
    : { asked, offer: preview.state.value };

/** Sends a confirmation; a command the Node took settles the draft and reads the lists again. */
const sendWith =
  ({ confirm, onConfirmed }: CommandParts) =>
  (program: ReturnType<typeof sendOffer>, asked: Asked) => {
    confirm.run(program, (outcome) => {
      if (outcome !== "sent") return;
      asked.onDone?.();
      onConfirmed();
    });
  };

/** A new ask previews, and one that reads goes on at once; a cancel drops the preview's answer (`useCommand`), so a dropped command that reads never goes. */
const startWith = (parts: CommandParts) => (asked: Asked) => {
  if (parts.starts.pass() === undefined) return;
  parts.latch.open();
  parts.confirm.reset();
  parts.setAsked(asked);
  parts.preview.run(offerOf(asked), (offer) => {
    if (offer.class !== "mutating") sendWith(parts)(sendOffer(offer), asked);
  });
};

/** Run on a ready offer: once per offer (`latch`), and never between a start and the next render (`starts`). */
const confirmWith = (parts: CommandParts, shown: CommandRun) => {
  const held = offered(parts);
  if (shown.status !== "ready" || held === undefined) return;
  if (parts.starts.pass() === undefined) return;
  if (parts.latch.pass() !== undefined)
    sendWith(parts)(sendOffer(held.offer), held.asked);
};

/**
 * The presses of the run over the composer, outside React: Run goes once
 * per offer; Try again confirms the same offer again after no answer;
 * Cancel drops the run, except a command on its way; Ask again previews
 * the same ask once its offer no longer held.
 */
export const commandControls = (
  parts: CommandParts,
  shown: CommandRun,
): CommandPresses => {
  const start = startWith(parts);
  const send = sendWith(parts);
  return {
    askAgain: () => {
      if (parts.asked !== undefined) start(parts.asked);
    },
    cancel: () => {
      if (shown.status === "confirming") return;
      parts.preview.reset();
      parts.confirm.reset();
    },
    confirm: () => {
      confirmWith(parts, shown);
    },
    retry: () => {
      const held = offered(parts);
      if (shown.status !== "unanswered" || held === undefined) return;
      if (parts.starts.pass() !== undefined)
        send(confirmAgain(held.offer), held.asked);
    },
    start,
  };
};
