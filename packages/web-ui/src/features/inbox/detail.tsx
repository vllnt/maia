import { type ReactNode, useEffect } from "react";

import type { Approval } from "@maiaos/sdk";

import { useCommand } from "../../command/index.js";
import { useHost } from "../../host/index.js";
import { FaultNotice, Loading } from "../../records/index.js";
import { Meta, type MetaItem, Moment } from "../../screens/index.js";

import { AnswerView } from "./answer.js";
import {
  RiskNote,
  useFocusWhen,
  WaitingLine,
  WhyAsked,
} from "./decision/index.js";
import { respondRun } from "./respond.js";
import { nameOf, type SessionLabels } from "./session-labels.js";
import { type ApprovalState, useApproval } from "./use-approval.js";
import {
  askedLine,
  changedUnderThem,
  kindLabel,
  ruleLine,
  STATUS_LABEL,
} from "./words.js";

/** The fact of a request when the Node recorded it, and none when it did not. */
const recorded = (
  label: string,
  value: string | undefined,
): readonly MetaItem[] => (value === undefined ? [] : [[label, value]]);

const askedFacts = (
  approval: Approval,
  labels: SessionLabels,
): readonly MetaItem[] => [
  ["From", nameOf(labels, approval.sessionId)],
  ...recorded("Agent", labels.get(approval.sessionId)?.agent),
  ["Runs on", approval.executor],
  ["Asked", <Moment iso={approval.createdAt} key="asked" />],
  ["Expires", <Moment iso={approval.expiresAt} key="expires" />],
];

const decidedBy = (actorId: string): string =>
  actorId === "node" ? "The Node" : actorId;

const resolutionFacts = ({
  resolution,
  status,
}: Approval): readonly MetaItem[] =>
  resolution === undefined
    ? []
    : [
        ["Outcome", STATUS_LABEL[status]],
        ["Decided by", decidedBy(resolution.actorId)],
        ["Decided", <Moment iso={resolution.resolvedAt} key="decided" />],
        ...recorded(
          "Applies to",
          resolution.forSession === true
            ? "The rest of this Session"
            : undefined,
        ),
        ...recorded("Reason", resolution.reason),
        ...recorded("Answer", resolution.answer),
      ];

/**
 * The exact text a person decides on, in monospace: "Waiting for approval"
 * above it while it waits, and the first line of the rule that asked below it.
 */
const Asked = ({ approval }: { readonly approval: Approval }) => (
  <>
    <h3>What it asks</h3>
    {approval.status === "pending" ? (
      <WaitingLine
        text={
          approval.kind === "question"
            ? "Waiting for your answer"
            : "Waiting for approval"
        }
      />
    ) : null}
    <pre className="inbox-request">{approval.summary}</pre>
    <RiskNote
      {...(approval.reason === undefined ? {} : { reason: approval.reason })}
    />
  </>
);

/**
 * One request as the Node holds it: its kind and state, who asked and when,
 * the exact text a person decides on with the first line of the rule that
 * asked, how it ended once it did, and a disclosure that says why the person
 * decides: the agent, the kind of request and the whole rule. `children` is
 * what a person does with it.
 */
export const DetailView = ({
  approval,
  children,
  focusHeading = false,
  labels,
}: {
  readonly approval: Approval;
  readonly children?: ReactNode;
  /** Whether the heading takes focus when it appears. */
  readonly focusHeading?: boolean;
  readonly labels: SessionLabels;
}) => {
  const heading = useFocusWhen<HTMLHeadingElement>(focusHeading);
  return (
    <section aria-label="Request" className="inbox-detail">
      <header className="inbox-header">
        <h2 ref={heading} tabIndex={-1}>
          {kindLabel(approval.kind)}
        </h2>
        <p className="inbox-state" data-state={approval.status}>
          {STATUS_LABEL[approval.status]}
        </p>
      </header>
      <Meta items={askedFacts(approval, labels)} />
      <Asked approval={approval} />
      {approval.status === "pending" ? null : (
        <Meta items={resolutionFacts(approval)} />
      )}
      {children}
      <WhyAsked asked={askedLine(approval)} rule={ruleLine(approval.reason)} />
    </section>
  );
};

/** The request a view of a read shows: loading, why there is none, or the request. */
export const ReadView = ({
  children,
  state,
}: {
  readonly children: (approval: Approval) => ReactNode;
  readonly state: ApprovalState;
}) => {
  if (state.status === "loading") return <Loading what="request" />;
  if (state.status === "not_found")
    return (
      <div className="notice" data-state="not_found" role="status">
        <p className="notice-title">Not found</p>
        <p>The Node holds no such request any more.</p>
      </div>
    );
  if (state.status !== "ready")
    return (
      <FaultNotice
        fault={state.status}
        unavailable="The Node must serve approval.show."
      />
    );
  return children(state.value);
};

/**
 * One request, read from the Node when it opens, with the controls to answer
 * it. An answer binds to the digest of the text the person read, and the
 * Node refuses it if the request changed or is no longer open: the screen says
 * so and reads the request again. After an answer the request shows as the
 * Node recorded it, and `onAnswered` reads the list again.
 */
export const ApprovalDetail = ({
  approvalId,
  focusHeading = false,
  labels,
  onAnswered,
}: {
  readonly approvalId: string;
  readonly focusHeading?: boolean;
  readonly labels: SessionLabels;
  readonly onAnswered: () => void;
}) => {
  const { client } = useHost();
  const { reload, state } = useApproval(approvalId);
  const answer = useCommand(respondRun(client));
  const answered = answer.state;
  useEffect(() => {
    if (answered.status === "done") onAnswered();
    if (answered.status === "failed" && changedUnderThem(answered)) {
      reload();
      onAnswered();
    }
  }, [answered, onAnswered, reload]);
  return (
    <ReadView state={state}>
      {(read) => {
        const approval =
          answered.status === "done" ? answered.receipt.approval : read;
        return (
          <DetailView
            approval={approval}
            focusHeading={focusHeading}
            labels={labels}
          >
            <AnswerView
              approval={approval}
              onChoose={(decision) => {
                answer.start({
                  ...decision,
                  approvalId: approval.approvalId,
                  requestDigest: approval.requestDigest,
                });
              }}
              onRetry={() => {
                answer.retry();
              }}
              state={answered}
            />
          </DetailView>
        );
      }}
    </ReadView>
  );
};
