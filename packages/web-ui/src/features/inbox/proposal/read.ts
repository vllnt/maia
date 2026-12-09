import { useMemo } from "react";

import type {
  InboxItem,
  InboxRespondResult,
  InboxShowResult,
  LocalNodeClient,
} from "@maiaos/sdk";
import { Effect } from "effect";

import type { CommandCall } from "../../../command/index.js";
import { readOnce, useHost } from "../../../host/index.js";
import type { Loaded } from "../../../records/index.js";
import type { Denial } from "../decision/index.js";
import { type Reread, useReread } from "../decision/index.js";

/** A bot's proposal (B4): the exact operation and input a person decides on. */
export type Proposal = NonNullable<InboxShowResult["confirmation"]>;

/** A proposal and the item that holds it, as `inbox.show` answers. */
export type ProposalShown = {
  readonly item: InboxItem;
  readonly proposal: Proposal;
};

/** A proposal as a screen shows it: loading, as the Node holds it, or why there is none. */
export type ProposalState = Loaded<ProposalShown>;

/**
 * One `inbox.show` as the screen's state. An item that holds no proposal is
 * `not_found`: the Node holds no proposal by that identifier.
 */
export const readProposal = (
  client: LocalNodeClient,
  itemId: string,
): Effect.Effect<ProposalState> =>
  readOnce((options) => client.showInboxItem({ itemId }, options)).pipe(
    Effect.match({
      onFailure: (fault): ProposalState => ({ status: fault }),
      onSuccess: ({ confirmation, item }): ProposalState =>
        confirmation === undefined
          ? { status: "not_found" }
          : { status: "ready", value: { item, proposal: confirmation } },
    }),
  );

/** The proposal an item holds, read when the component mounts and again on `reload`. */
export const useProposal = (itemId: string): Reread<ProposalShown> => {
  const { client } = useHost();
  return useReread(
    useMemo(() => readProposal(client, itemId), [client, itemId]),
  );
};

/** A person's decision on a proposal, bound to the digest of the proposal they read. A proposal takes approve or deny alone. */
export type ProposalDecision = ProposalChoice & {
  readonly itemId: string;
  readonly requestDigest: string;
};

/** Approve, or deny with the reason the person wrote, which the bot reads back. */
export type ProposalChoice = Denial | { readonly decision: "approve" };

/**
 * The SDK call of a decision (`inbox.respond`), under the command's ID. The
 * request digest binds it to the proposal the person read: the Node refuses
 * it if the proposal differs. A retry sends the same command ID, so the Node
 * records one decision.
 */
export const decideRun =
  (client: LocalNodeClient) =>
  (
    decision: ProposalDecision,
    { commandId, options }: CommandCall,
  ): Promise<InboxRespondResult> =>
    client.respondToInboxItem({ ...decision, commandId }, options);

/** Who proposed: the bot's name while the Node knows the bot, else its identifier. */
export const botOf = ({ item, proposal }: ProposalShown): string =>
  item.botName ?? proposal.principalName ?? proposal.principalId;
