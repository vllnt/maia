import type { MaiaFeatureOperationMethod } from "@maiaos/protocol/feature-registry";

const COORDINATOR =
  "A coordinator or worker calls it while running work, not a person.";
const MIGRATE =
  "A step of the CLI's 'migrate plan', which reads a migration file on the person's machine; no screen imports one.";
const OWN_INBOX =
  "A Session's or run's own inbox, read with its worker credential.";
const PI_RPC =
  "The Pi RPC integration is protocol-only; the CLI inventory disables it.";
const PLUMBING =
  "Plumbing under another operation the screens call (Session create, relocation or the observation stream).";
const RELEASE_DISABLED =
  "Release-disabled, protocol-only or lifecycle-only in the CLI inventory.";
const SESSION_MARK =
  "A Session marks a job of its own as one it waits on, with its own credential; a person sees the mark in the Session tab's Background jobs.";
const SESSION_CREDENTIAL =
  "A Session's own credential leases its ports; a person never does.";
const SESSION_POST =
  "A Session posts a must-read text with its own credential; a person reads it in the Inbox and marks it read.";
const TERMINAL_REFUSED =
  "The Node refuses this terminal step from every client; the paired terminal operations cover the pane.";
const UPLOAD_STEP =
  "An upload step inside the knowledge add preview and confirm.";
const VOICE =
  "The voice surface has no screen in the one UI yet; decided with the voice slice.";
const WAIT =
  "A blocking wait for the CLI; a screen shows the live update instead.";

/**
 * Operations no screen needs, each with why: a person never calls them, or
 * no client may. `surface.test.ts` fails on an entry the web
 * calls after all. Adding one needs a reason a reviewer can check.
 */
export const SURFACE_EXEMPT: Partial<
  Readonly<Record<MaiaFeatureOperationMethod, string>>
> = {
  ["board.task.renew"]: COORDINATOR,
  ["execution.placement.create"]: PLUMBING,
  ["execution.relocation.reconcile"]: PLUMBING,
  ["execution.worktree.create"]: PLUMBING,
  ["execution.worktree.reconcile"]: PLUMBING,
  ["inbox.post"]: SESSION_POST,
  ["integration.apply.pi-rpc"]: PI_RPC,
  ["integration.plan.pi-rpc"]: PI_RPC,
  ["integration.remove.pi-rpc"]: PI_RPC,
  ["integration.status.pi-rpc"]: PI_RPC,
  ["migration.plan.check"]: MIGRATE,
  ["monitor.bootstrap.create"]: PLUMBING,
  ["node.shutdown"]: RELEASE_DISABLED,
  ["port.lease.acquire"]: SESSION_CREDENTIAL,
  ["port.lease.release"]: SESSION_CREDENTIAL,
  ["port.lease.renew"]: SESSION_CREDENTIAL,
  ["project.knowledge.add.chunk"]: UPLOAD_STEP,
  ["project.knowledge.add.commit"]: UPLOAD_STEP,
  ["project.knowledge.search"]: RELEASE_DISABLED,
  ["run.dispatch.settle-terminal"]: COORDINATOR,
  ["run.inbox.ack"]: OWN_INBOX,
  ["run.inbox.check"]: OWN_INBOX,
  ["run.ledger.create"]: COORDINATOR,
  ["run.ledger.task.dispatch"]: COORDINATOR,
  ["run.ledger.task.settle"]: COORDINATOR,
  ["run.question.cancel"]: COORDINATOR,
  ["run.question.open"]: COORDINATOR,
  ["runtime.probe"]: RELEASE_DISABLED,
  ["secret.http"]: RELEASE_DISABLED,
  ["secret.reference"]: RELEASE_DISABLED,
  ["secret.request"]: RELEASE_DISABLED,
  ["session.background.mark"]: SESSION_MARK,
  ["session.command.send"]: RELEASE_DISABLED,
  ["session.inbox.ack"]: OWN_INBOX,
  ["session.inbox.check"]: OWN_INBOX,
  ["session.tools.show"]: COORDINATOR,
  ["session.wait"]: WAIT,
  ["terminal.controller.renew"]: TERMINAL_REFUSED,
  ["terminal.mutation.reconcile"]: TERMINAL_REFUSED,
  ["terminal.observer.attach"]: TERMINAL_REFUSED,
  ["terminal.observer.check"]: TERMINAL_REFUSED,
  ["terminal.observer.detach"]: TERMINAL_REFUSED,
  ["terminal.observer.resync"]: TERMINAL_REFUSED,
  ["terminal.session.delete"]: TERMINAL_REFUSED,
  ["terminal.session.restart"]: TERMINAL_REFUSED,
  ["turn.wait"]: WAIT,
  ["voice.managed-turn.confirm"]: VOICE,
  ["voice.managed-turn.preview"]: VOICE,
  ["voice.orchestrator.context.show"]: VOICE,
  ["voice.orchestrator.tool.call"]: VOICE,
  ["voice.pi.relay"]: VOICE,
  ["voice.pi.relay.preview"]: VOICE,
  ["voice.pi.relay.reconcile"]: VOICE,
};
