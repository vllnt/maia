import { type ReactNode, useEffect } from "react";

import type { InboxRespondResult } from "@maiaos/sdk";

import { type CommandState, useCommand } from "../../../command/index.js";
import { useHost } from "../../../host/index.js";
import { FaultNotice, Loading } from "../../../records/index.js";
import { Meta, type MetaItem, Moment } from "../../../screens/index.js";
import {
  decidedBy,
  DenyForm,
  useFocusWhen,
  WaitingLine,
  WhyAsked,
} from "../decision/index.js";

import {
  botOf,
  decideRun,
  type Proposal,
  type ProposalChoice,
  type ProposalShown,
  type ProposalState,
  useProposal,
} from "./read.js";
import {
  PROPOSAL_LABEL,
  PROPOSAL_STATUS,
  proposalFailureText,
} from "./words.js";

type Decide = (choice: ProposalChoice) => void;

/** The proposal as it stands after the last decision: the Node's answer once it took it, else the proposal read. */
export const standing = (
  read: Proposal,
  state: CommandState<InboxRespondResult>,
): Proposal =>
  state.status === "done" && "confirmation" in state.receipt
    ? state.receipt.confirmation
    : read;

/** What the last decision came to, in the words a person reads. */
export const decisionText = (
  state: CommandState<InboxRespondResult>,
): string => {
  switch (state.status) {
    case "done":
      return "confirmation" in state.receipt
        ? `${PROPOSAL_STATUS[state.receipt.confirmation.status].label}.${
            state.receipt.delivery === "duplicate"
              ? " The Node had already recorded this decision."
              : ""
          }`
        : "Recorded.";
    case "failed":
      return proposalFailureText(state);
    case "idle":
      return "";
    case "running":
      return "Sending your decision…";
  }
};

/** Pretty JSON of a proposal's input, shown as text, never as HTML. */
export const inputText = (input: Proposal["input"]): string =>
  JSON.stringify(input, null, 2);

const targetsText = (targets: Proposal["targets"]): string =>
  targets.length === 0
    ? "None named"
    : targets.map(({ id, type }) => `${type} ${id}`).join(", ");

const proposalFacts = (shown: ProposalShown): readonly MetaItem[] => [
  ["From", botOf(shown)],
  ["Targets", targetsText(shown.proposal.targets)],
  ["Proposed", <Moment iso={shown.proposal.createdAt} key="proposed" />],
  ["Expires", <Moment iso={shown.proposal.expiresAt} key="expires" />],
];

/** Why the person denied the proposal, when they said. */
const reasonOf = (reason: string | undefined): readonly MetaItem[] =>
  reason === undefined ? [] : [["Reason", reason]];

/** The receipt of the operation a confirmed proposal ran, when the Node names one. */
const receiptOf = (receiptId: string | undefined): readonly MetaItem[] =>
  receiptId === undefined ? [] : [["Receipt", receiptId]];

const outcomeFacts = ({ resolution, status }: Proposal): readonly MetaItem[] =>
  resolution === undefined
    ? []
    : [
        ["Outcome", PROPOSAL_STATUS[status].label],
        ["Decided by", decidedBy(resolution.actorId)],
        ["Decided", <Moment iso={resolution.resolvedAt} key="decided" />],
        ...reasonOf(resolution.reason),
        ...receiptOf(resolution.executedReceiptId),
      ];

/**
 * Approve (the primary choice), and Decline with an optional reason the bot
 * reads back; Retry after a decision the Node did not acknowledge.
 */
const Choices = ({
  onDecide,
  onRetry,
  state,
}: {
  readonly onDecide: Decide;
  readonly onRetry: () => void;
  readonly state: CommandState<InboxRespondResult>;
}) => {
  const busy = state.status === "running";
  return (
    <>
      <div className="inbox-actions">
        <button
          className="inbox-primary"
          disabled={busy}
          onClick={() => {
            onDecide({ decision: "approve" });
          }}
          type="button"
        >
          Approve
        </button>
        {state.status === "failed" && state.reason === "offline" ? (
          <button onClick={onRetry} type="button">
            Retry decision
          </button>
        ) : null}
      </div>
      <DenyForm busy={busy} onChoose={onDecide} />
    </>
  );
};

/** The exact operation in monospace, and its input in full as pretty JSON. */
const Operation = ({ proposal }: { readonly proposal: Proposal }) => (
  <>
    <h3>What it proposes</h3>
    {proposal.status === "pending" ? (
      <WaitingLine text="Waiting for approval" />
    ) : null}
    <pre aria-label="Operation" className="inbox-request">
      {proposal.operation}
    </pre>
    <pre aria-label="Input" className="inbox-request">
      {inputText(proposal.input)}
    </pre>
  </>
);

/**
 * One bot's proposal as the Node holds it: the bot that proposed it, the
 * exact operation and input, its targets and expiry, Approve and Decline while
 * it waits, how it ended once it did, and what the last decision came to.
 */
export const ProposalView = ({
  focusHeading = false,
  onDecide,
  onRetry,
  shown,
  state,
}: {
  readonly focusHeading?: boolean;
  readonly onDecide: Decide;
  readonly onRetry: () => void;
  readonly shown: ProposalShown;
  readonly state: CommandState<InboxRespondResult>;
}) => {
  const heading = useFocusWhen<HTMLHeadingElement>(focusHeading);
  const proposal = standing(shown.proposal, state);
  const status = PROPOSAL_STATUS[proposal.status];
  return (
    <section aria-label="Proposal" className="inbox-detail">
      <header className="inbox-header">
        <h2 ref={heading} tabIndex={-1}>
          {PROPOSAL_LABEL}
        </h2>
        <p className="inbox-state" data-state={status.state}>
          {status.label}
        </p>
      </header>
      <Meta items={proposalFacts({ ...shown, proposal })} />
      <Operation proposal={proposal} />
      {proposal.status === "pending" ? (
        <Choices onDecide={onDecide} onRetry={onRetry} state={state} />
      ) : (
        <Meta items={outcomeFacts(proposal)} />
      )}
      <p className="inbox-status" data-status={state.status} role="status">
        {decisionText(state)}
      </p>
      <WhyAsked
        asked={`${botOf(shown)} asks to run an operation on this Node.`}
        rule="A bot outside this Node proposed it. Nothing runs unless you approve it, and the Node records that you decided."
      />
    </section>
  );
};

/** The read of one proposal: loading, why there is none, or the proposal. */
const ProposalRead = ({
  children,
  state,
}: {
  readonly children: (shown: ProposalShown) => ReactNode;
  readonly state: ProposalState;
}) => {
  if (state.status === "loading") return <Loading what="proposal" />;
  if (state.status === "not_found")
    return (
      <div className="notice" data-state="not_found" role="status">
        <p className="notice-title">Not found</p>
        <p>The Node holds no such proposal any more.</p>
      </div>
    );
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve inbox.show."
      />
    );
  return children(state.value);
};

/**
 * One bot's proposal, read from the Node when it opens (`inbox.show`), with
 * Approve and Decline sent through `inbox.respond` bound to the digest of the
 * proposal read. After a decision `onDecided` reads the list again; after a
 * refusal the screen says why and reads the proposal again too.
 */
export const ProposalDetail = ({
  focusHeading = false,
  itemId,
  onDecided,
}: {
  readonly focusHeading?: boolean;
  readonly itemId: string;
  readonly onDecided: () => void;
}) => {
  const { client } = useHost();
  const { reload, state } = useProposal(itemId);
  const decide = useCommand(decideRun(client));
  const decided = decide.state;
  useEffect(() => {
    if (decided.status === "done") onDecided();
    if (decided.status === "failed" && decided.reason !== "offline") {
      reload();
      onDecided();
    }
  }, [decided, onDecided, reload]);
  return (
    <ProposalRead state={state}>
      {(shown) => (
        <ProposalView
          focusHeading={focusHeading}
          onDecide={(choice) => {
            decide.start({
              ...choice,
              itemId,
              requestDigest: shown.proposal.requestDigest,
            });
          }}
          onRetry={() => {
            decide.retry();
          }}
          shown={shown}
          state={decided}
        />
      )}
    </ProposalRead>
  );
};
