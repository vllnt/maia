import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

/** Vendor executor Sessions and their turns, as the Desktop daily driver drives them. */
export const SESSION_FEATURE_OPERATIONS = [
  {
    method: "session.create",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "native-idempotent",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: false,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session create (<workspace-id> | --workspace <workspace-id> | --project <project-id>) [--command-id <id>] [--role <worker|orchestrator>] [--connection <connection-id> [--executor <codex-cli|claude-code>] [--model <id>] | --executor <codex-cli|claude-code> | --agent-definition <key> --agent-definition-version <version> --agent-definition-digest <sha256>] [--base <branch-tag-or-commit>] [--message <text> | --prompt-stdin | --from-file <path>]",
      coordinator: {
        description:
          'Create a Session in a Workspace. Set executor ("codex-cli" or "claude-code") to let the Node pick the account with the most usage left, or connectionId to bind one account; a gateway connectionId also needs executor and may take a model; expectedRevision is "0". Without worktree the worker only reads the Workspace; with worktree.baseRef (a branch, tag or commit) it codes in its own new worktree on branch maia/<workspace-id>. Choose a unique commandId and reuse it to retry. The result\'s session.id is the sessionId the other Session tools take.',
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "createSession" },
  },
  {
    method: "session.start",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session start <session-id> --expected-revision <revision> [--command-id <id>] [--wait]",
      coordinator: {
        description:
          "Admit a created Session for launch at its current revision. The receipt confirms admission only; poll session_show until the state is running, which also returns the revision turn_send needs. Fails as saturated when the Node, the account slots or its limit window are full.",
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "startSession" },
  },
  {
    method: "session.stop",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session stop <session-id> --expected-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Stop a Session at its current revision: queued turns fail, a running turn settles outcome-unknown, and the Session keeps its vendor thread for resume.",
        destructive: true,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "stopSession" },
  },
  {
    method: "session.resume",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session resume <session-id> --expected-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Resume a stopped or failed Session at its current revision, on its recorded vendor thread when it has one.",
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "resumeSession" },
  },
  {
    method: "session.archive",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] session archive <session-id> --expected-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Archive a coding Session at its current revision: stop it, commit any uncommitted work to its branch (kept) and remove its worktree after a delay. Merging, rebasing and pull requests stay with a person.",
        destructive: true,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "archiveSession" },
  },
  {
    method: "session.diff",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] session diff <session-id> [--stat]",
      coordinator: {
        description:
          "Show what a coding Session changed against its base revision: each file with its line counts and, unless stat is true, the patch (truncated past 48 KiB).",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "diffSession" },
  },
  {
    method: "session.observe",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] session observe [<session-id>...] [--stall-after <10..86400 seconds>]",
      coordinator: {
        description:
          "Live runtime view of running Sessions (or the listed ones): running turn and elapsed time, activity, idle time, process usage and health (idle, working, stalled).",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "observeSessions" },
  },
  {
    method: "session.events.list",
    nodeHandler: "session",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] session events <session-id> [--limit <1..32>] [--after <session-cursor>]",
      coordinator: {
        description:
          'Durable Session history, up to 32 events per page. First page: afterSessionCursor "0"; next page: nextSessionCursor.',
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "listSessionEvents" },
  },
  {
    method: "turn.send",
    nodeHandler: "turn",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "message", "receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] turn send <session-id> --prompt-stdin --expected-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Send one text prompt to a running Session at its current revision (session_show, or the sessionRevision of its newest turn); the turn queues behind any running turn. A stale revision fails with a message naming the current one.",
        destructive: false,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "sendTurn" },
  },
  {
    method: "turn.wait",
    nodeHandler: "turn",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] turn wait <turn-id>... [--any] [--timeout <1..86400 seconds>]",
      coordinator: {
        description:
          "Hold up to waitMilliseconds (at most 4000, so one call stays inside the 5-second request deadline) until all (mode all) or any (mode any) listed turns settle; call again to keep waiting.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "waitTurns" },
  },
  {
    method: "turn.show",
    nodeHandler: "turn",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: false,
      risk: "read",
    },
    primitives: ["read"],
    projections: {
      cli: "maia [--json] [--profile <name>] turn show <turn-id> [--include-content]",
      coordinator: {
        description:
          "Show one turn: state, revision, failure reason and, once completed, the response text.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "showTurn" },
  },
  {
    method: "turn.interrupt",
    nodeHandler: "turn",
    policy: {
      confirmation: "none",
      effectClass: "native-reconcilable",
      idempotency: "command-id",
      ownReceipt: true,
      receipt: "required",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["receipt"],
    projections: {
      cli: "maia [--json] [--profile <name>] turn interrupt <turn-id> --expected-revision <revision> [--command-id <id>]",
      coordinator: {
        description:
          "Interrupt a running turn at its Session's current revision (session_show, or turn_show's sessionRevision when it is the Session's newest turn). A stale revision fails with a message naming the current one.",
        destructive: true,
        readOnly: false,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "interruptTurn" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SESSION_FEATURE: MaiaOperationsFeature<
  "session",
  typeof SESSION_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "session",
  operations: SESSION_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/session/v1",
});
