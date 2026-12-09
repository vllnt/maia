"use client";

import { useRef } from "react";

import type { LocalNodeCallResult } from "@maiaos/sdk";
import { Effect } from "effect";

import { writeNode } from "../../connection";
import { useFlow } from "../../host";
import type { ChangeFlow } from "../../preview-shell/node-flow";
import type { ShipRequest } from "../../preview-shell/session-tab";
import type { Review } from "../../preview-shell/skills";

type ShipPreview = LocalNodeCallResult<"session.git.ship.preview">;
type Shipped = LocalNodeCallResult<"session.git.ship.confirm">;

/** What shipping a Session would do (`session.git.ship.preview`): the Node fills the commit message, title and body. Nothing changes yet. */
export const previewShip = ({ sessionId }: ShipRequest) =>
  writeNode((client, { commandId, options }) =>
    client.call("session.git.ship.preview", { commandId, sessionId }, options),
  );

/**
 * Confirms a previewed ship (`session.git.ship.confirm`) under the preview's
 * own command id, repeating what it sealed: a retry answers with the first
 * receipt and ships nothing twice.
 */
export const confirmShip = (preview: ShipPreview) =>
  writeNode(
    (client, { commandId, options }) =>
      client.call(
        "session.git.ship.confirm",
        {
          body: preview.body,
          commandId,
          draft: preview.draft,
          headRevision: preview.headRevision,
          inputDigest: preview.inputDigest,
          ...(preview.message === undefined
            ? {}
            : { message: preview.message }),
          proof: preview.proof,
          sessionId: preview.sessionId,
          title: preview.title,
          tree: preview.tree,
          validUntil: preview.validUntil,
        },
        options,
      ),
    preview.commandId,
  );

const plural = (count: number, noun: string) =>
  `${String(count)} ${noun}${count === 1 ? "" : "s"}`;

/** The commit step in words: what it commits and under which author, or nothing to commit. */
const commitText = ({
  commit,
  deletions,
  insertions,
  totalFiles,
}: ShipPreview) =>
  commit === undefined
    ? "Nothing is left to commit."
    : `It commits ${plural(totalFiles, "file")} (+${String(insertions)} −${String(deletions)}) as “${commit.message.split("\n", 1)[0] ?? ""}” by ${commit.author.name} <${commit.author.email}>.`;

const pullText = ({ draft, pullRequest, title }: ShipPreview) =>
  pullRequest.action === "create"
    ? `opens a ${draft ? "draft " : ""}pull request into ${pullRequest.base} titled “${title}”.`
    : `updates pull request #${String(pullRequest.number)} titled “${title}”.`;

/** What a person confirms for a ship, in the Node's preview's words. */
export const shipReview = (preview: ShipPreview): Review => ({
  confirm: "Ship",
  description: `${commitText(preview)} It pushes ${plural(preview.push.commits, "commit")} to ${preview.push.repository} on ${preview.push.branch}, then ${pullText(preview)} Nothing changes until you confirm.`,
  title: `Ship ${preview.branch}?`,
});

/** The Node's receipt for a ship, in words. */
export const shipReceipt = ({
  delivery,
  pullRequest,
  receipt,
}: Pick<Shipped, "delivery" | "pullRequest"> & {
  readonly receipt: Pick<Shipped["receipt"], "receiptId">;
}): string =>
  `${delivery === "duplicate" ? "Already shipped" : "Shipped"}: pull request #${String(pullRequest.number)} ${pullRequest.action}, ${pullRequest.url}. Receipt ${receipt.receiptId}.`;

const NOTHING_ASKED = { text: "Open a Session to ship it." };

const IGNORE_DONE = () => {
  // The Session tab reads the Node again on its own pace; the receipt says what changed.
};

/** One ship of a Session through `session.git.ship.*`: the Node's preview, the person's confirmation, then the receipt. */
export const useLiveSessionShip = (): ChangeFlow<ShipRequest> => {
  const request = useRef<ShipRequest | undefined>(undefined);
  const flow = useFlow({
    confirm: confirmShip,
    onDone: IGNORE_DONE,
    preview: () =>
      request.current === undefined
        ? Effect.fail(NOTHING_ASKED)
        : previewShip(request.current),
    receipt: shipReceipt,
    review: shipReview,
  });
  return {
    ...flow,
    ask: (next) => {
      request.current = next;
      flow.onAsk();
    },
  };
};
