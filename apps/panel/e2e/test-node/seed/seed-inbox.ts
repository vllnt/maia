import type {
  Approval,
  ApprovalRespondResult,
  InboxItem,
  InboxRespondResult,
  InboxSettleResult,
  InboxShowResult,
  Session,
} from "@maiaos/sdk";
import type { Page } from "@playwright/test";

import { type Override, overrideMethod } from "../relay.js";

import type { AreaSeed } from "./areas.js";
import { SESSION_ID, type SessionPlace } from "./seed-sessions.js";

/**
 * The Inbox area's seed: it runs after the base seed. A worker raises a
 * request and the test Node starts none (it has no qualified host for a
 * process), so it holds none and seeds nothing: the empty Inbox comes from the
 * real Node. A spec for requests answers the approval methods at the relay
 * (`overrideMethod`) with `fakeInbox` below. The SDK's types describe the
 * records, so a drift from the protocol fails the build.
 */
export const seed: AreaSeed = () => Promise.resolve();

const EXPIRES = "2026-11-23T09:00:00.000Z";
const DECIDED = "2026-11-23T08:30:00.000Z";
const PERSON = "actor_local_user";
const OTHER_PERSON = "actor_other_person";

/** The identifier of each request of the specs. */
export const REQUESTS = {
  edit: "approval_panel_edit",
  push: "approval_panel_push",
  question: "approval_panel_question",
  tests: "approval_panel_tests",
} as const;

/** The words each request asks, as a person reads them. */
export const ASKS = {
  edit: "Edit apps/panel/src/main.tsx",
  push: "git push origin maia/fix-flaky-panel-test",
  question: "Which database should the migration run on?",
  tests: "pnpm --filter @maiaos/panel test",
} as const;

/** The labels of the question's two options. */
export const OPTIONS = {
  local: "Use the local database",
  staging: "Use the staging database",
} as const;

const digestOf = (hex: string) => `sha256:${hex.repeat(64)}`;

/** The digest a request has once its text changed while it waited. */
export const CHANGED_DIGEST = digestOf("9");

type Asked = Partial<Pick<Approval, "options" | "reason">> &
  Pick<
    Approval,
    | "approvalId"
    | "createdAt"
    | "forSessionOffered"
    | "kind"
    | "requestDigest"
    | "summary"
  >;

/** A request of the faked Session that waits on a person. */
const waiting = (place: SessionPlace, asked: Asked): Approval => ({
  executor: "claude-code",
  expiresAt: EXPIRES,
  revision: "1",
  schemaVersion: "maia.approval/v1",
  sessionId: SESSION_ID,
  status: "pending",
  turnId: "turn_panel_inbox",
  workspaceId: place.workspaceId,
  ...asked,
});

const testsRequest = (place: SessionPlace) =>
  waiting(place, {
    approvalId: REQUESTS.tests,
    createdAt: "2026-11-23T08:01:00.000Z",
    forSessionOffered: true,
    kind: "command",
    reason: "Run the panel tests after the fix.",
    requestDigest: digestOf("1"),
    summary: ASKS.tests,
  });

const editRequest = (place: SessionPlace) =>
  waiting(place, {
    approvalId: REQUESTS.edit,
    createdAt: "2026-11-23T08:02:00.000Z",
    forSessionOffered: false,
    kind: "file_change",
    requestDigest: digestOf("2"),
    summary: ASKS.edit,
  });

const questionRequest = (place: SessionPlace) =>
  waiting(place, {
    approvalId: REQUESTS.question,
    createdAt: "2026-11-23T08:03:00.000Z",
    forSessionOffered: false,
    kind: "question",
    options: [
      { label: OPTIONS.staging, optionId: "staging" },
      { label: OPTIONS.local, optionId: "local" },
    ],
    requestDigest: digestOf("3"),
    summary: ASKS.question,
  });

const pushRequest = (place: SessionPlace) =>
  waiting(place, {
    approvalId: REQUESTS.push,
    createdAt: "2026-11-23T08:04:00.000Z",
    forSessionOffered: false,
    kind: "command",
    requestDigest: digestOf("4"),
    summary: ASKS.push,
  });

/**
 * Four requests of one Session, oldest first: a command that offers approving
 * for the Session, a file change, a question with two options, and a command
 * that does not. The Inbox lists them newest first.
 */
export const requestsOf = (place: SessionPlace): readonly Approval[] => [
  testsRequest(place),
  editRequest(place),
  questionRequest(place),
  pushRequest(place),
];

/** One of the four requests of `requestsOf`. */
export const requestOf = (
  place: SessionPlace,
  approvalId: (typeof REQUESTS)[keyof typeof REQUESTS],
): Approval => {
  const found = requestsOf(place).find(
    (request) => request.approvalId === approvalId,
  );
  if (found === undefined) throw new Error(`No request ${approvalId}.`);
  return found;
};

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const decisionAllowed = (approval: Approval, decision: string): boolean => {
  if (decision === "deny") return true;
  if (approval.kind === "question") return decision === "answer";
  return (
    decision === "approve" ||
    (decision === "approve_for_session" && approval.forSessionOffered)
  );
};

const statusOf = (decision: string): "answered" | "approved" | "denied" => {
  if (decision === "answer") return "answered";
  return decision === "deny" ? "denied" : "approved";
};

const resultOf = (
  approval: Approval,
  commandId: string,
  delivery: ApprovalRespondResult["delivery"],
): ApprovalRespondResult => ({
  approval,
  commandId,
  delivery,
  method: "approval.respond",
  receipt: {
    actorId: approval.resolution?.actorId ?? PERSON,
    aggregateRevision: approval.revision,
    commandId,
    createdAt: DECIDED,
    eventCursor: "9",
    method: "approval.respond",
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: approval.approvalId, type: "approval" },
    updatedAt: DECIDED,
  },
});

/** What one faked Node holds and has heard. */
type Kept = {
  /** The parameters of each `approval.respond` the page sent, in order. */
  readonly answers: unknown[];
  /** The request each command ID decided. */
  readonly commands: Map<string, string>;
  readonly held: Map<string, Approval>;
  /** Whether the next answer takes effect and its reply never reaches the page. */
  readonly lose: { next: boolean };
};

const keptOf = (initial: readonly Approval[]): Kept => ({
  answers: [],
  commands: new Map(),
  held: new Map(initial.map((request) => [request.approvalId, request])),
  lose: { next: false },
});

const resolved = (request: Approval, parameters: unknown): Approval => {
  const decision = String(field(parameters, "decision"));
  const answer = field(parameters, "answer");
  const reason = field(parameters, "reason");
  return {
    ...request,
    resolution: {
      actorId: PERSON,
      ...(typeof answer === "string" ? { answer } : {}),
      ...(decision === "approve_for_session"
        ? { forSession: true as const }
        : {}),
      ...(typeof reason === "string" ? { reason } : {}),
      resolvedAt: DECIDED,
    },
    revision: "2",
    status: statusOf(decision),
  };
};

/** Answers `approval.respond` as the Node's `respondToApproval` does. */
const respondTo = (kept: Kept, parameters: unknown): Override => {
  kept.answers.push(parameters);
  const request = kept.held.get(String(field(parameters, "approvalId")));
  const commandId = String(field(parameters, "commandId"));
  if (request === undefined) return { refusal: "resource_not_found" };
  if (kept.commands.get(commandId) === request.approvalId)
    return { result: resultOf(request, commandId, "duplicate") };
  if (request.status !== "pending") return { refusal: "approval_closed" };
  if (field(parameters, "requestDigest") !== request.requestDigest)
    return { refusal: "approval_request_changed" };
  if (!decisionAllowed(request, String(field(parameters, "decision"))))
    return { refusal: "frame_invalid" };
  const settled = resolved(request, parameters);
  kept.held.set(settled.approvalId, settled);
  kept.commands.set(commandId, settled.approvalId);
  if (!kept.lose.next) return { result: resultOf(settled, commandId, "new") };
  kept.lose.next = false;
  return { silence: true };
};

const waitingOf = (kept: Kept): readonly Approval[] =>
  [...kept.held.values()]
    .filter(({ status }) => status === "pending")
    .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt));

const serveReads = async (page: Page, kept: Kept, session: Session) => {
  await overrideMethod(page, "session.show", () => ({
    result: { method: "session.show", session },
  }));
  await overrideMethod(page, "approval.list", () => ({
    result: { items: waitingOf(kept), method: "approval.list" },
  }));
  await overrideMethod(page, "approval.show", (parameters) => {
    const request = kept.held.get(String(field(parameters, "approvalId")));
    return request === undefined
      ? { refusal: "resource_not_found" }
      : { result: { approval: request, method: "approval.show" } };
  });
};

const change = (kept: Kept, approvalId: string, update: Partial<Approval>) => {
  const request = kept.held.get(approvalId);
  if (request !== undefined)
    kept.held.set(approvalId, { ...request, ...update });
};

/**
 * The requests of one faked Node. It answers as the Node's `respondToApproval`
 * does: an answer bound to the digest the person read counts once; the same
 * command ID again replays the first answer (`duplicate`); a request already
 * settled gives `approval_closed`, one whose text changed gives
 * `approval_request_changed`, a decision its kind does not take gives
 * `frame_invalid`, and an unknown request gives `resource_not_found`.
 * `arrive`, `settleElsewhere`, `rewrite` and `loseNextReply` are what happens
 * to the Node while the page is open.
 */
export const fakeInbox = (initial: readonly Approval[], session: Session) => {
  const kept = keptOf(initial);
  return {
    /** The parameters of each `approval.respond` the page sent, in order. */
    answers: kept.answers,
    /** A worker raises a request. */
    arrive: (request: Approval) => {
      kept.held.set(request.approvalId, request);
    },
    /** The next answer takes effect, but its reply never reaches the page. */
    loseNextReply: () => {
      kept.lose.next = true;
    },
    /** The text of a request changes while it waits, and so does its digest. */
    rewrite: (approvalId: string, summary: string) => {
      change(kept, approvalId, { requestDigest: CHANGED_DIGEST, summary });
    },
    /** Answers the reads of the screen and its answers at the relay. */
    serve: async (page: Page) => {
      await serveReads(page, kept, session);
      await overrideMethod(page, "approval.respond", (parameters) =>
        respondTo(kept, parameters),
      );
    },
    /** Answers the reads of the screen at the relay and nothing else. */
    serveReads: (page: Page) => serveReads(page, kept, session),
    /** Another person denies a request while the page shows it. */
    settleElsewhere: (approvalId: string) => {
      change(kept, approvalId, {
        resolution: { actorId: OTHER_PERSON, resolvedAt: DECIDED },
        revision: "2",
        status: "denied",
      });
    },
  };
};

/** The must-read text of the specs (MUSTREAD-1): what a Session posted for its person. */
export const MUST_READ = {
  itemId: `inbox_${"a".repeat(32)}`,
  markdown: "# Release notes\n\n- The panel lists must-read texts.",
  title: "Draft: release notes",
} as const;

/** The must-read item, open, posted between the file change and the question. */
const mustReadItem = (): InboxItem => ({
  createdAt: "2026-11-23T08:02:30.000Z",
  itemId: MUST_READ.itemId,
  kind: "must_read",
  principalId: PERSON,
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  sessionId: SESSION_ID,
  state: "open",
  title: MUST_READ.title,
  updatedAt: "2026-11-23T08:02:30.000Z",
});

const settledResult = (
  item: InboxItem,
  commandId: string,
  delivery: InboxSettleResult["delivery"],
): InboxSettleResult => ({
  commandId,
  delivery,
  item,
  method: "inbox.settle",
  receipt: {
    actorId: PERSON,
    aggregateRevision: item.revision,
    commandId,
    createdAt: DECIDED,
    eventCursor: "10",
    method: "inbox.settle",
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: item.itemId, type: "inbox_item" },
    updatedAt: DECIDED,
  },
});

/** What the faked must-read item holds, and what the page sent it. */
type MustReadKept = {
  readonly commands: Set<string>;
  item: InboxItem;
  /** The parameters of each `inbox.settle` the page sent, in order. */
  readonly settles: unknown[];
};

/** Answers `inbox.settle` as the Node's inbox does. */
const settleMustRead = (kept: MustReadKept, parameters: unknown): Override => {
  kept.settles.push(parameters);
  const commandId = String(field(parameters, "commandId"));
  if (kept.commands.has(commandId))
    return { result: settledResult(kept.item, commandId, "duplicate") };
  if (kept.item.state === "settled") return { refusal: "approval_closed" };
  if (field(parameters, "expectedRevision") !== kept.item.revision)
    return { refusal: "storage_conflict" };
  kept.item = {
    ...kept.item,
    revision: "2",
    state: "settled",
    updatedAt: DECIDED,
  };
  kept.commands.add(commandId);
  return { result: settledResult(kept.item, commandId, "new") };
};

const serveMustRead = async (page: Page, kept: MustReadKept) => {
  await overrideMethod(page, "inbox.list", () => ({
    result: {
      items: kept.item.state === "open" ? [kept.item] : [],
      method: "inbox.list",
    },
  }));
  await overrideMethod(page, "inbox.show", () => ({
    result: {
      item: kept.item,
      markdown: MUST_READ.markdown,
      method: "inbox.show",
    },
  }));
  await overrideMethod(page, "inbox.settle", (parameters) =>
    settleMustRead(kept, parameters),
  );
};

/**
 * One must-read item at the relay, answered as the Node's inbox does:
 * `inbox.list` lists it while open, `inbox.show` gives its text, and
 * `inbox.settle` marks it read once at the revision the person read; the same
 * command ID again replays it, and a settled item gives `approval_closed`.
 */
export const fakeMustRead = () => {
  const kept: MustReadKept = {
    commands: new Set(),
    item: mustReadItem(),
    settles: [],
  };
  return {
    serve: (page: Page) => serveMustRead(page, kept),
    settles: kept.settles,
  };
};

/** A bot's proposal (B4): the operation and input a person decides on. */
type Proposal = NonNullable<InboxShowResult["confirmation"]>;

/** The bot's proposal of the specs: what a bot outside the Node asked over `/mcp`. */
export const PROPOSAL = {
  bot: "deploy-bot",
  botId: "principal_deploy_bot",
  digest: digestOf("7"),
  itemId: `inbox_${"b".repeat(32)}`,
  operation: "session.archive",
} as const;

/** The input the bot proposes, as the Node stores it. */
export const PROPOSED_INPUT = {
  commandId: "command_bot_archive",
  expectedRevision: "3",
  sessionId: SESSION_ID,
} as const;

const PROPOSED_AT = "2026-11-23T08:05:00.000Z";

const proposalItem = (): InboxItem => ({
  botName: PROPOSAL.bot,
  createdAt: PROPOSED_AT,
  itemId: PROPOSAL.itemId,
  kind: "confirmation",
  principalId: PERSON,
  revision: "1",
  schemaVersion: "maia.inbox/v1",
  state: "open",
  updatedAt: PROPOSED_AT,
});

const proposalOf = (): Proposal => ({
  createdAt: PROPOSED_AT,
  expiresAt: EXPIRES,
  input: { ...PROPOSED_INPUT },
  inputDigest: "c".repeat(64),
  itemId: PROPOSAL.itemId,
  operation: PROPOSAL.operation,
  principalId: PROPOSAL.botId,
  principalName: PROPOSAL.bot,
  requestDigest: PROPOSAL.digest,
  revision: "3",
  status: "pending",
  targets: [{ id: SESSION_ID, type: "session" }],
});

/** What the faked proposal holds, and what the page sent it. */
type ProposalKept = {
  /** The parameters of each `inbox.respond` the page sent, in order. */
  readonly answers: unknown[];
  readonly commands: Set<string>;
  item: InboxItem;
  proposal: Proposal;
};

const decidedResult = (
  kept: ProposalKept,
  commandId: string,
  delivery: InboxRespondResult["delivery"],
): InboxRespondResult => ({
  commandId,
  confirmation: kept.proposal,
  delivery,
  item: kept.item,
  method: "inbox.respond",
  receipt: {
    actorId: PERSON,
    aggregateRevision: kept.item.revision,
    commandId,
    createdAt: DECIDED,
    eventCursor: "11",
    method: "inbox.respond",
    proposedBy: PROPOSAL.botId,
    receiptId: `receipt_${commandId}`,
    schemaVersion: 1,
    state: "succeeded",
    target: { id: kept.item.itemId, type: "inbox_item" },
    updatedAt: DECIDED,
  },
});

/** Why the Node refuses a decision on the proposal as it stands, if it does. */
const refusalOf = (kept: ProposalKept, parameters: unknown) => {
  const { requestDigest, status } = kept.proposal;
  if (status === "confirmed" || status === "denied") return "approval_closed";
  if (status === "expired") return "approval_expired";
  if (field(parameters, "requestDigest") !== requestDigest)
    return "approval_request_changed";
  const decision = field(parameters, "decision");
  return decision === "approve" || decision === "deny"
    ? undefined
    : "frame_invalid";
};

/** Answers `inbox.respond` as the Node's `decideProposal` does: it runs nothing. */
const decide = (kept: ProposalKept, parameters: unknown): Override => {
  kept.answers.push(parameters);
  const commandId = String(field(parameters, "commandId"));
  if (kept.commands.has(commandId))
    return { result: decidedResult(kept, commandId, "duplicate") };
  const refusal = refusalOf(kept, parameters);
  if (refusal !== undefined) return { refusal };
  const reason = field(parameters, "reason");
  kept.proposal = {
    ...kept.proposal,
    resolution: {
      actorId: PERSON,
      ...(typeof reason === "string" ? { reason } : {}),
      resolvedAt: DECIDED,
    },
    status:
      field(parameters, "decision") === "approve" ? "confirmed" : "denied",
  };
  kept.item = {
    ...kept.item,
    revision: "2",
    state: "settled",
    updatedAt: DECIDED,
  };
  kept.commands.add(commandId);
  return { result: decidedResult(kept, commandId, "new") };
};

const serveProposal = async (page: Page, kept: ProposalKept) => {
  await overrideMethod(page, "inbox.list", () => ({
    result: {
      items: kept.item.state === "open" ? [kept.item] : [],
      method: "inbox.list",
    },
  }));
  await overrideMethod(page, "inbox.show", () => ({
    result: {
      confirmation: kept.proposal,
      item: kept.item,
      method: "inbox.show",
    },
  }));
  await overrideMethod(page, "inbox.respond", (parameters) =>
    decide(kept, parameters),
  );
};

/**
 * One bot's proposal at the relay, answered as the Node's inbox does:
 * `inbox.list` lists its `confirmation` item while open, `inbox.show` gives
 * the proposal, and `inbox.respond` records one approve or deny bound to the
 * digest read; the same command ID again replays it, a decided proposal gives
 * `approval_closed` and an expired one `approval_expired`. `expire` is the
 * proposal's expiry passing while the page shows it.
 */
export const fakeProposal = () => {
  const kept: ProposalKept = {
    answers: [],
    commands: new Set(),
    item: proposalItem(),
    proposal: proposalOf(),
  };
  return {
    /** The parameters of each `inbox.respond` the page sent, in order. */
    answers: kept.answers,
    expire: () => {
      kept.proposal = { ...kept.proposal, status: "expired" };
    },
    serve: (page: Page) => serveProposal(page, kept),
  };
};
