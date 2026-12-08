import type {
  ProjectContextRecordResult,
  ReceiptGetResult,
  SessionArchiveResult,
  SessionCreateParameters,
  SessionCreateResult,
  SessionCreationInput,
  SessionCreationOutcome,
  SessionCreationPlan,
  SessionShowResult,
  TurnShowResult,
  WorkspaceShowResult,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import type * as Effect from "effect/Effect";

import type { OutputContext } from "../../command-line/emit/index.js";
import type { CliArgumentError } from "../../command-line/input/index.js";
import type { CliNodeEffect } from "../../local-node/index.js";

/**
 * What `session move` asks of one Node. Naming these operations, not the
 * CLI's whole dependency set, keeps the command out of the command-tree cycle.
 * `CliDependencies` holds each one, and the move test checks the command
 * against `LeafRunner`.
 */
export type MoveDependencies = {
  readonly archiveSession?: (input: {
    readonly commandId: string;
    readonly expectedRevision: string;
    readonly sessionId: string;
    readonly summary: string;
  }) => CliNodeEffect<SessionArchiveResult>;
  readonly createSession: (input: {
    readonly commandId: string;
    readonly executor?: SessionCreateParameters["executor"];
    readonly labels: SessionCreateParameters["labels"];
    readonly workspaceId: string;
  }) => CliNodeEffect<SessionCreateResult>;
  readonly getReceipt: (commandId: string) => CliNodeEffect<ReceiptGetResult>;
  /** The Nodes this client paired with, read from its own files without asking a Node. */
  readonly listPairedNodes?: () => CliNodeEffect<
    readonly { readonly name: string }[]
  >;
  readonly planSessions?: (
    input: SessionCreationInput,
  ) => CliNodeEffect<SessionCreationPlan>;
  readonly recordProjectContext: (input: {
    readonly body: string;
    readonly commandId: string;
    readonly projectId: string;
  }) => CliNodeEffect<ProjectContextRecordResult>;
  readonly runSessions?: (
    plan: SessionCreationPlan,
    options?: { readonly until?: "created" },
  ) => CliNodeEffect<readonly SessionCreationOutcome[]>;
  readonly showSession: (sessionId: string) => CliNodeEffect<SessionShowResult>;
  readonly showTurn: (turnId: string) => CliNodeEffect<TurnShowResult>;
  readonly showWorkspace: (
    workspaceId: string,
  ) => CliNodeEffect<WorkspaceShowResult>;
};

/** The part of the CLI's context the move reads: where it writes, the Node it addresses and the Nodes it can bind. */
export type MoveContext = OutputContext & {
  readonly bindNode?: (name: string) => MoveDependencies;
  readonly dependencies: MoveDependencies;
  readonly node?: string;
};

export type MoveServices = SecureRandom.SecureRandom;

export type MoveEffect = Effect.Effect<number, CliArgumentError, MoveServices>;
