import {
  defineMaiaFeature,
  type MaiaFeatureOperationDescriptor,
  type MaiaOperationsFeature,
} from "../feature/descriptor/index.js";

const NOT_FOR_AGENTS = {
  access: "unsupported",
  reason: "Agent definitions may not request Session commands yet.",
} as const;

/**
 * A Session's native slash commands (X2a, D-235). Each executor declares the
 * commands its transport takes at a harness version, by class; the Node runs
 * no other. A command reaches the executor as the text of one turn, under
 * that turn's `turn.send` receipt. The list also names the Project's custom
 * commands, read from files inside the Session's working directory, the
 * way `session.diff` shows its files. A paired client and Desktop may list,
 * preview and confirm a command; `send` stays the coordinator's.
 */
export const SESSION_COMMAND_FEATURE_OPERATIONS = [
  {
    method: "session.command.list",
    nodeHandler: "sessionCommand",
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
      agent: NOT_FOR_AGENTS,
      cli: true,
      coordinator: {
        description:
          "List the native slash commands a Session's executor declares, with each one's class: read-only commands run with session_command_send, mutating ones need a person's confirmation, refused ones never run and may name the Maia operation to use instead, custom ones are the Project's own and run when sent as a message.",
        destructive: false,
        readOnly: true,
      },
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "session.command.send",
    nodeHandler: "sessionCommand",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "required",
      receiptMethod: "turn.send",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["message", "preview", "receipt"],
    projections: {
      agent: NOT_FOR_AGENTS,
      cli: false,
      coordinator: {
        description:
          "Run a declared native slash command (without the slash) on a Session at its current revision. A read-only command is sent as the Session's next turn and returns that turn's receipt; a mutating one returns its preview, which only a person can confirm. An undeclared or refused command fails with session_command_refused naming it.",
        destructive: false,
        readOnly: false,
        target: "sessionId",
      },
      desktop: false,
      mobile: false,
      paired: false,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "session.command.preview",
    nodeHandler: "sessionCommand",
    policy: {
      confirmation: "none",
      effectClass: "none",
      idempotency: "none",
      ownReceipt: false,
      receipt: "none",
      releaseQualified: false,
      revisionGuard: true,
      risk: "reversible",
    },
    primitives: ["preview"],
    projections: {
      agent: {
        access: "human-only",
        reason: "A person reviews a Session command before confirming it.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
  {
    method: "session.command.confirm",
    nodeHandler: "sessionCommand",
    policy: {
      confirmation: "trusted-client-required",
      effectClass: "external-uncertain",
      idempotency: "command-id",
      ownReceipt: false,
      receipt: "required",
      receiptMethod: "turn.send",
      releaseQualified: false,
      revisionGuard: true,
      risk: "consequential",
    },
    primitives: ["confirmation", "message", "receipt"],
    projections: {
      agent: {
        access: "human-only",
        reason:
          "Only a person confirms a Session command, behind a trusted client confirmation.",
      },
      cli: true,
      coordinator: false,
      desktop: "reviewed-renderer-local-node",
      mobile: false,
      paired: true,
      voice: false,
    },
    sdk: { client: "local-node", operation: "call" },
  },
] as const satisfies readonly MaiaFeatureOperationDescriptor[];

export const SESSION_COMMAND_FEATURE: MaiaOperationsFeature<
  "session-command",
  typeof SESSION_COMMAND_FEATURE_OPERATIONS
> = defineMaiaFeature({
  contributions: { routines: [], rules: [], schedules: [], skills: [] },
  id: "session-command",
  operations: SESSION_COMMAND_FEATURE_OPERATIONS,
  schemaVersion: "maia.feature/session-command/v1",
});
