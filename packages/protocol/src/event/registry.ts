import { sessionAttachmentChangedSchema } from "../discovery/index.js";
import { goalChangedSchema, goalDriftChangedSchema } from "../goal/index.js";
import { inboxMustReadPostedSchema } from "../inbox/index.js";
import {
  projectPageChangedSchema,
  projectPageMovedSchema,
} from "../project-page/index.js";
import {
  projectInstructionsChangedSchema,
  projectKnowledgeChangedSchema,
} from "../project-workspace/index.js";
import type { RuntimeSchema } from "../runtime-schema/index.js";
import {
  secretRequestedSchema,
  secretSetSchema,
  secretUsedSchema,
} from "../secret/index.js";
import { triggerChangedSchema } from "../trigger/index.js";

import {
  MAX_EVENT_PAYLOAD_BYTES,
  SESSION_TEARDOWN_EVENT_VERSION,
} from "./format.js";
import {
  admissionRefusedSchema,
  nodeMemoryChangedSchema,
  nodeRepositoryReadoptedSchema,
  nodeStartedSchema,
  nodeStoppingSchema,
} from "./lifecycle/index.js";
import {
  sessionActivityChangedSchema,
  sessionStatusChangedSchema,
} from "./session-activity.js";
import {
  updateDoneSchema,
  updateRolledBackSchema,
  updateStartedSchema,
} from "./update.js";
import {
  approvalRequestedSchema,
  approvalResolvedSchema,
  interactionChangedSchema,
} from "./waiting/index.js";
import {
  sessionSetupCompletedSchema,
  sessionTeardownCompletedSchema,
} from "./worktree-outcome/index.js";

/** Who may read a kind through the event reads: a `public` kind streams, an `internal` one does not. */
export type EventExposure = "internal" | "public";

export type EventKindRegistration = {
  readonly exposure: EventExposure;
  readonly kind: string;
  /** The largest payload, in UTF-8 bytes, an append of this kind may carry. */
  readonly maxPayloadBytes: number;
  /** The schema an append of this kind has to match; absent means any JSON object. */
  readonly payloadSchema?: RuntimeSchema<unknown>;
  /** The component that produces the kind: the first segment of `kind`. */
  readonly source: string;
  /** The payload version an append of this kind must carry (`v` on the envelope). */
  readonly version: number;
};

/**
 * Every kind the Node writes to `domain_events` today, by source, written
 * without the source prefix. Each is `internal` until a slice that streams it
 * marks it `public`, and keeps the journal's payload cap until that slice
 * registers a tighter schema. A producer registers its new kind here.
 */
const EXISTING_KINDS: readonly (readonly [string, readonly string[]])[] = [
  // Registered with the webhooks (D-203) with strict payloads.
  ["admission", ["refused"]],
  ["agent", ["created", "disabled", "revised"]],
  [
    "board",
    [
      "message.posted",
      "message.replied",
      "task.assigned",
      "task.cancelled",
      "task.claimed",
      "task.completed",
      "task.created",
      "task.delegated",
      "task.failed",
      "task.needs.replaced",
      "task.planned",
      "task.promoted",
      "task.readied",
      "task.released",
      "task.renewed",
      "task.reopened",
      "task.updated",
    ],
  ],
  ["approval", ["requested", "resolved"]],
  [
    "browser",
    [
      "acted",
      "closed",
      "navigated",
      "opened",
      "preview.exited",
      "preview.started",
      "preview.stopped",
      "screenshot.taken",
    ],
  ],
  ["editor", ["opened"]],
  ["trigger", ["cancelled", "created", "expired", "failed", "fired"]],
  [
    "connection",
    [
      "created",
      "state.changed",
      "capacity.changed",
      "limit.recorded",
      "login.started",
      "login.completed",
      "grant.changed",
      "pool.changed",
      "github.created",
      "github.revoked",
    ],
  ],
  ["container", ["created", "renamed"]],
  ["delivery", ["acknowledged", "acknowledgement-receipt"]],
  ["dispatch", ["settled"]],
  [
    "execution",
    [
      "placement.created",
      "relocation.prepared",
      "relocation.reconciled",
      "worktree.checkpoint.prepared",
      "worktree.checkpoint.running",
      "worktree.checkpoint.succeeded",
      "worktree.checkpoint.failed",
      "worktree.checkpoint.outcome_unknown",
      "command.prepared",
      "command.running",
      "command.succeeded",
      "command.failed",
      "command.outcome_unknown",
      "file.read.prepared",
      "file.read.running",
      "file.read.succeeded",
      "file.read.failed",
      "file.read.outcome_unknown",
      "worktree.reconciled",
      "worktree.create.prepared",
      "worktree.create.dispatching",
      "worktree.create.succeeded",
      "worktree.create.failed",
      "worktree.create.cleanup_unknown",
      "worktree.create.outcome_unknown",
      "worktree.import.prepared",
      "worktree.import.dispatching",
      "worktree.import.succeeded",
      "worktree.import.failed",
      "worktree.import.cleanup_unknown",
      "worktree.import.outcome_unknown",
      "worktree.remove.prepared",
      "worktree.remove.dispatching",
      "worktree.remove.succeeded",
      "worktree.remove.failed",
      "worktree.remove.cleanup_unknown",
      "worktree.remove.outcome_unknown",
    ],
  ],
  ["drift", ["raised", "settled"]],
  ["goal", ["changed"]],
  ["harness", ["installed", "updated"]],
  ["hold", ["placed", "released"]],
  ["inbox", ["must-read.posted", "posted", "settled", "snoozed"]],
  [
    "integration",
    [
      "authorization.applied",
      "authorization.revoking",
      "authorization.update-policy.set",
    ],
  ],
  ["interaction", ["created", "answered", "cancelled"]],
  ["mcp-server", ["added", "removed"]],
  ["project-link", ["linked", "unlinked"]],
  [
    "port",
    [
      "lease.acquired",
      "lease.renewed",
      "lease.released",
      "lease.release.repeated",
      "lease.expired",
    ],
  ],
  [
    "project",
    [
      "created",
      "registered",
      "renamed",
      "archived",
      "restored",
      "guard.changed",
      "context.recorded",
      "instructions.changed",
      "knowledge.changed",
      "page.changed",
      "page.moved",
    ],
  ],
  [
    "pr",
    [
      "checks.rerun",
      "checks.rerun.claimed",
      "checks.rerun.refused",
      "linked",
      "merged",
      "shipped",
      "status.changed",
      "unlinked",
      "watch.changed",
    ],
  ],
  ["question", ["opened", "answered", "cancelled"]],
  [
    "remote_node",
    [
      "registered",
      "installing",
      "ready",
      "install_failed",
      "removing",
      "removed",
      "remove_failed",
    ],
  ],
  [
    "routine",
    [
      "created",
      "paused",
      "resumed",
      "disabled",
      "updated",
      "moved",
      "fire.recorded",
      "trigger.created",
      "trigger.disabled",
    ],
  ],
  [
    "run",
    [
      "created",
      "ledger.created",
      "ledger.task.dispatched",
      "ledger.task.settled",
    ],
  ],
  ["secret", ["requested", "set", "used"]],
  [
    "session",
    [
      "created",
      "spawned",
      "executor.switched",
      "renamed",
      "pinned",
      "settings.changed",
      "tools.changed",
      "stopped",
      "archived",
      "unarchived",
      "checkpoint.rewound",
      "start.requested",
      "resume.requested",
      "runtime.started",
      "runtime.resumed",
      "runtime.failed",
      "runtime.recovery.requested",
      "runtime.recovery.updated",
      "message.sent",
      "inbox.acknowledged",
      "worktree.removed",
      "agent-permission.granted",
      "setup.approved",
      "setup.completed",
      "teardown.completed",
      "spawn-caps.changed",
      "child.linked",
      "child.orphaned",
      "child.reconciled",
      "activity.changed",
      "status.changed",
      "usage-limit.changed",
      "background.marked",
      "background.cancelled",
      // A Session's claim on a native session (D-426), with strict payloads.
      "attached",
      "detached",
      // One person's read mark and snooze of a Session, on the
      // `session-triage` subject, so the Session's revision stays.
      "read.marked",
      "snooze.changed",
    ],
  ],
  ["skills", ["sync.changed"]],
  ["team-workspace", ["bootstrapped"]],
  [
    "terminal",
    [
      "create.rejected",
      "mutation.outcome-unknown",
      "create.recorded",
      "controller.request.recorded",
      "controller.acquire.recorded",
      "controller.release.recorded",
      "input.write.recorded",
      "session.resize.recorded",
      "session.signal.recorded",
      "session.close.recorded",
    ],
  ],
  [
    "turn",
    [
      "queued",
      "dispatching",
      "started",
      "completed",
      "failed",
      "cancelled",
      "cancel.lost",
      "interrupted",
      "interrupt.prepared",
      "interrupt.dispatching",
      "interrupt.acknowledged",
      "interrupt.outcome-unknown",
      "interrupt.settled",
      "steered",
      "promoted",
      "promote.lost",
      "edited",
      "compacted",
    ],
  ],
  [
    "node",
    [
      "started",
      "stopping",
      "pairing.changed",
      "principal.changed",
      "reach.changed",
      "memory.changed",
      "repository.readopted",
      "snapshot.restored",
      "update.apply-requested",
      "update.paused",
      "update.policy-set",
      "update.resumed",
      "update.rollback-requested",
    ],
  ],
  // Registered ahead of their producer (ZU2a, D-196) with strict payloads.
  ["update", ["started", "done", "rolled_back"]],
  ["voice", ["pi.relay.acknowledged"]],
  ["webhook", ["added", "redelivered", "removed", "tested"]],
  [
    "workspace",
    [
      "selected",
      "execution.configured",
      "membership.attached",
      "repository.attached",
    ],
  ],
];

const ACTIVITY_PAYLOAD_BYTES = 256;
const ATTACHMENT_PAYLOAD_BYTES = 512;
const GOAL_PAYLOAD_BYTES = 512;
const INSTRUCTIONS_PAYLOAD_BYTES = 512;
const UPDATE_PAYLOAD_BYTES = 512;
const LIFECYCLE_PAYLOAD_BYTES = 256;
const READOPTION_PAYLOAD_BYTES = 512;
const SECRET_PAYLOAD_BYTES = 512;
const MUST_READ_PAYLOAD_BYTES = 256;
const WAITING_PAYLOAD_BYTES = 512;
const KNOWLEDGE_PAYLOAD_BYTES = 512;
/** A Session, a state, a topic and up to 16 trigger ids. */
const TRIGGER_PAYLOAD_BYTES = 1024;
/** Ids and a revision: a Page, its Project and up to 32 block ids. */
const PAGE_PAYLOAD_BYTES = 3072;
/** A Session ID, a state, a reason code and a script digest. */
const WORKTREE_OUTCOME_PAYLOAD_BYTES = 512;

/** The kinds that carry their own payload schema and a cap tighter than the journal's. */
const OWN_PAYLOADS: ReadonlyMap<
  string,
  Pick<EventKindRegistration, "maxPayloadBytes" | "payloadSchema"> &
    Partial<Pick<EventKindRegistration, "version">>
> = new Map([
  [
    "admission.refused",
    {
      maxPayloadBytes: LIFECYCLE_PAYLOAD_BYTES,
      payloadSchema: admissionRefusedSchema,
    },
  ],
  [
    "approval.requested",
    {
      maxPayloadBytes: WAITING_PAYLOAD_BYTES,
      payloadSchema: approvalRequestedSchema,
    },
  ],
  [
    "approval.resolved",
    {
      maxPayloadBytes: WAITING_PAYLOAD_BYTES,
      payloadSchema: approvalResolvedSchema,
    },
  ],
  [
    "drift.raised",
    {
      maxPayloadBytes: GOAL_PAYLOAD_BYTES,
      payloadSchema: goalDriftChangedSchema,
    },
  ],
  [
    "drift.settled",
    {
      maxPayloadBytes: GOAL_PAYLOAD_BYTES,
      payloadSchema: goalDriftChangedSchema,
    },
  ],
  [
    "goal.changed",
    { maxPayloadBytes: GOAL_PAYLOAD_BYTES, payloadSchema: goalChangedSchema },
  ],
  [
    "inbox.must-read.posted",
    {
      maxPayloadBytes: MUST_READ_PAYLOAD_BYTES,
      payloadSchema: inboxMustReadPostedSchema,
    },
  ],
  [
    "interaction.answered",
    {
      maxPayloadBytes: WAITING_PAYLOAD_BYTES,
      payloadSchema: interactionChangedSchema,
    },
  ],
  [
    "interaction.cancelled",
    {
      maxPayloadBytes: WAITING_PAYLOAD_BYTES,
      payloadSchema: interactionChangedSchema,
    },
  ],
  [
    "interaction.created",
    {
      maxPayloadBytes: WAITING_PAYLOAD_BYTES,
      payloadSchema: interactionChangedSchema,
    },
  ],
  [
    "node.memory.changed",
    {
      maxPayloadBytes: LIFECYCLE_PAYLOAD_BYTES,
      payloadSchema: nodeMemoryChangedSchema,
    },
  ],
  [
    "node.repository.readopted",
    {
      maxPayloadBytes: READOPTION_PAYLOAD_BYTES,
      payloadSchema: nodeRepositoryReadoptedSchema,
    },
  ],
  [
    "node.started",
    {
      maxPayloadBytes: LIFECYCLE_PAYLOAD_BYTES,
      payloadSchema: nodeStartedSchema,
    },
  ],
  [
    "node.stopping",
    {
      maxPayloadBytes: LIFECYCLE_PAYLOAD_BYTES,
      payloadSchema: nodeStoppingSchema,
    },
  ],
  [
    "project.instructions.changed",
    {
      maxPayloadBytes: INSTRUCTIONS_PAYLOAD_BYTES,
      payloadSchema: projectInstructionsChangedSchema,
    },
  ],
  [
    "project.knowledge.changed",
    {
      maxPayloadBytes: KNOWLEDGE_PAYLOAD_BYTES,
      payloadSchema: projectKnowledgeChangedSchema,
    },
  ],
  [
    "project.page.changed",
    {
      maxPayloadBytes: PAGE_PAYLOAD_BYTES,
      payloadSchema: projectPageChangedSchema,
    },
  ],
  [
    "project.page.moved",
    {
      maxPayloadBytes: PAGE_PAYLOAD_BYTES,
      payloadSchema: projectPageMovedSchema,
    },
  ],
  [
    "secret.requested",
    {
      maxPayloadBytes: SECRET_PAYLOAD_BYTES,
      payloadSchema: secretRequestedSchema,
    },
  ],
  [
    "secret.set",
    { maxPayloadBytes: SECRET_PAYLOAD_BYTES, payloadSchema: secretSetSchema },
  ],
  [
    "secret.used",
    { maxPayloadBytes: SECRET_PAYLOAD_BYTES, payloadSchema: secretUsedSchema },
  ],
  [
    "session.activity.changed",
    {
      maxPayloadBytes: ACTIVITY_PAYLOAD_BYTES,
      payloadSchema: sessionActivityChangedSchema,
    },
  ],
  [
    "session.attached",
    {
      maxPayloadBytes: ATTACHMENT_PAYLOAD_BYTES,
      payloadSchema: sessionAttachmentChangedSchema,
    },
  ],
  [
    "session.detached",
    {
      maxPayloadBytes: ATTACHMENT_PAYLOAD_BYTES,
      payloadSchema: sessionAttachmentChangedSchema,
    },
  ],
  [
    "session.setup.completed",
    {
      maxPayloadBytes: WORKTREE_OUTCOME_PAYLOAD_BYTES,
      payloadSchema: sessionSetupCompletedSchema,
    },
  ],
  [
    "session.status.changed",
    {
      maxPayloadBytes: ACTIVITY_PAYLOAD_BYTES,
      payloadSchema: sessionStatusChangedSchema,
    },
  ],
  [
    "session.teardown.completed",
    {
      maxPayloadBytes: WORKTREE_OUTCOME_PAYLOAD_BYTES,
      payloadSchema: sessionTeardownCompletedSchema,
      version: SESSION_TEARDOWN_EVENT_VERSION,
    },
  ],
  [
    "trigger.cancelled",
    {
      maxPayloadBytes: TRIGGER_PAYLOAD_BYTES,
      payloadSchema: triggerChangedSchema,
    },
  ],
  [
    "trigger.created",
    {
      maxPayloadBytes: TRIGGER_PAYLOAD_BYTES,
      payloadSchema: triggerChangedSchema,
    },
  ],
  [
    "trigger.expired",
    {
      maxPayloadBytes: TRIGGER_PAYLOAD_BYTES,
      payloadSchema: triggerChangedSchema,
    },
  ],
  [
    "trigger.failed",
    {
      maxPayloadBytes: TRIGGER_PAYLOAD_BYTES,
      payloadSchema: triggerChangedSchema,
    },
  ],
  [
    "trigger.fired",
    {
      maxPayloadBytes: TRIGGER_PAYLOAD_BYTES,
      payloadSchema: triggerChangedSchema,
    },
  ],
  [
    "update.done",
    { maxPayloadBytes: UPDATE_PAYLOAD_BYTES, payloadSchema: updateDoneSchema },
  ],
  [
    "update.rolled_back",
    {
      maxPayloadBytes: UPDATE_PAYLOAD_BYTES,
      payloadSchema: updateRolledBackSchema,
    },
  ],
  [
    "update.started",
    {
      maxPayloadBytes: UPDATE_PAYLOAD_BYTES,
      payloadSchema: updateStartedSchema,
    },
  ],
]);

/** Kinds an event read may return: IDs, class codes and time. Webhooks deliver their own fixed list. */
const PUBLIC_KINDS: ReadonlySet<string> = new Set([
  "admission.refused",
  "approval.requested",
  "approval.resolved",
  "drift.raised",
  "drift.settled",
  "goal.changed",
  "interaction.answered",
  "interaction.cancelled",
  "interaction.created",
  "node.memory.changed",
  "node.started",
  "node.stopping",
  "session.activity.changed",
  "session.setup.completed",
  "session.status.changed",
  "session.teardown.completed",
  "trigger.cancelled",
  "trigger.created",
  "trigger.expired",
  "trigger.failed",
  "trigger.fired",
]);

/** A kind's registration: the journal's defaults, tightened for a kind with its own schema. */
const registrationOf = (
  source: string,
  name: string,
): EventKindRegistration => {
  const kind = `${source}.${name}`;
  return {
    exposure: PUBLIC_KINDS.has(kind) ? "public" : "internal",
    kind,
    maxPayloadBytes: MAX_EVENT_PAYLOAD_BYTES,
    source,
    version: 1,
    ...OWN_PAYLOADS.get(kind),
  };
};

export const EVENT_KIND_REGISTRY: readonly EventKindRegistration[] =
  EXISTING_KINDS.flatMap(([source, names]) =>
    names.map((name) => registrationOf(source, name)),
  );

export const EVENT_SOURCES: readonly string[] = EXISTING_KINDS.map(
  ([source]) => source,
);

const byKind = new Map(EVENT_KIND_REGISTRY.map((entry) => [entry.kind, entry]));

/** The registration of a kind, or undefined for an unregistered one. */
export const findEventKind = (
  kind: string,
): EventKindRegistration | undefined => byKind.get(kind);
