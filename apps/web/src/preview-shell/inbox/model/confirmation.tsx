"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { ApprovalCard, type RequestReply } from "../../conversation/answer";
import {
  type BotConfirmation,
  type ConfirmationRead,
  useShellSource,
} from "../../frame";
import { TONE_TEXT } from "../../settings";

const META =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

/** Where the person's reply stands: none yet, on its way, taken, or refused with the Node's words. */
type Reply =
  | { readonly approve: boolean; readonly status: "done" }
  | { readonly status: "failed"; readonly text: string }
  | { readonly status: "idle" | "sending" };

/** The line a settled or answered proposal shows in place of its card. */
export const confirmationLineOf = (
  confirmation: Pick<BotConfirmation, "status">,
  reply: Reply,
): string | undefined => {
  if (reply.status === "sending") return "Sending your answer to the Node…";
  if (reply.status === "done")
    return reply.approve ? "Approved. The bot's operation runs." : "Denied.";
  switch (confirmation.status) {
    case "confirmed":
      return "Approved.";
    case "denied":
      return "Denied.";
    case "expired":
      return "This proposal expired before anyone answered it.";
    case "pending":
      return undefined;
  }
};

/** The bot's proposal the item holds, once the Node answered; a new item starts over. */
const useConfirmation = (itemId: string): ConfirmationRead | undefined => {
  const read = useShellSource()?.inbox?.confirmation;
  const [held, setHeld] = useState<{
    readonly itemId: string;
    readonly read: ConfirmationRead;
  }>();
  const ask = useEffectEvent((onRead: (read: ConfirmationRead) => void) => {
    if (read === undefined)
      onRead({ status: "failed", text: "This page reads no proposal." });
    else read(itemId, onRead);
  });
  useEffect(() => {
    let current = true;
    ask((shown) => {
      if (current) setHeld({ itemId, read: shown });
    });
    return () => {
      current = false;
    };
  }, [itemId]);
  return held?.itemId === itemId ? held.read : undefined;
};

/** Approve and Deny on a proposal (`inbox.respond`): the reply's state and the one write. */
const useReply = (itemId: string, digest: string) => {
  const confirm = useShellSource()?.inbox?.confirm;
  const [reply, setReply] = useState<Reply>({ status: "idle" });
  const send = ({ kind }: RequestReply) => {
    if (confirm === undefined) return;
    const approve = kind === "approve";
    setReply({ status: "sending" });
    confirm(
      { approve, digest, itemId },
      (text) => {
        setReply({ status: "failed", text });
      },
      () => {
        setReply({ approve, status: "done" });
      },
    );
  };
  return { reply, send };
};

/**
 * A bot's proposal, decided in place: the approval card naming the bot (its
 * name, else its id), the exact operation and its input, with Approve and
 * Deny bound to the digest the person read. The Node's words show under the
 * card when it refuses.
 */
export const ProposalCard = ({
  confirmation,
  itemId,
}: {
  readonly confirmation: BotConfirmation;
  readonly itemId: string;
}) => {
  const { reply, send } = useReply(itemId, confirmation.digest);
  const line = confirmationLineOf(confirmation, reply);
  if (line !== undefined)
    return (
      <p aria-live="polite" className={META}>
        {line}
      </p>
    );
  return (
    <div className="flex flex-col gap-y-1.5">
      <ApprovalCard
        asker={confirmation.botName ?? confirmation.botId}
        declineLabel="Deny"
        forSession={false}
        input={confirmation.input}
        onReply={send}
        requestKind="operation"
        summary={confirmation.operation}
      />
      {reply.status === "failed" ? (
        <p
          className={`m-0 text-[length:var(--shell-fs-meta)] ${TONE_TEXT.broken}`}
          role="alert"
        >
          {reply.text}
        </p>
      ) : null}
    </div>
  );
};

/** A confirmation item's proposal: read from the Node, then its card, or why the page cannot show it. */
export const BotProposal = ({ itemId }: { readonly itemId: string }) => {
  const read = useConfirmation(itemId);
  if (read === undefined) return <p className={META}>Reading the proposal…</p>;
  if (read.status === "failed") return <p className={META}>{read.text}</p>;
  return <ProposalCard confirmation={read.confirmation} itemId={itemId} />;
};
