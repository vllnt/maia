import type { IncomingMessage, ServerResponse } from "node:http";
import type { Socket } from "node:net";

import type {
  ApprovalRespondParameters,
  ApprovalRespondResult,
  RoutineTriggerCall,
  RoutineTriggerCallOutcome,
} from "@maiaos/protocol";
import type { Effect, Semaphore } from "effect";

import type { NodeRuntimeError } from "../../errors/index.js";
import type { makeNodeApiHeaderDeadline } from "../http/index.js";
import type { LoopbackPortStore } from "../loopback-port/index.js";
import type { BotMcpEndpoint } from "../mcp/index.js";
import type { NodeApiObservationInput } from "../observation/index.js";
import type { NodeApiPanelInput, PanelTickets } from "../panel/index.js";
import type {
  LocalNodeRequestExecutor,
  PairingCredentialRequestExecutor,
  SessionCredentialRequestExecutor,
} from "../request/index.js";

/** What a listener passes to its observation sockets. */
type ObservedInput = Pick<
  NodeApiObservationInput,
  | "attach"
  | "cursorSigningKey"
  | "database"
  | "instanceId"
  | "localCredential"
  | "resolvePairedCredential"
>;

export type NodeApiServerInput = ObservedInput & {
  /** Requests a paired client authenticates with its one-time code or its credential; absent, they fail. */
  readonly executePairingRequest?: PairingCredentialRequestExecutor;
  readonly executeRequest: LocalNodeRequestExecutor;
  /** Requests a Session authenticates with its own credential; absent, they fail. */
  readonly executeSessionRequest?: SessionCredentialRequestExecutor;
  /** Signed calls a Routine's trigger authenticates with its own signature, never a bearer; absent, the trigger route refuses every call. */
  readonly executeTriggerCall?: (
    call: RoutineTriggerCall,
  ) => Effect.Effect<RoutineTriggerCallOutcome, NodeRuntimeError>;
  /**
   * Refuses a Session or turn the coordinator must not drive: one of a
   * host-authority Session. Absent, the coordinator may not change any Session
   * or turn.
   */
  readonly guardCoordinatedSession?: (
    target: CoordinatedTarget,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Where the loopback listener keeps its port, so a restarted Node serves from the same origin; absent, every start takes a free port. */
  readonly loopbackPort?: LoopbackPortStore;
  /** The MCP endpoint of bot principals, on the loopback listener alone; absent, `/mcp` answers 404. */
  readonly mcp?: BotMcpEndpoint;
  /** The local web panel (#389), served on the loopback listener alone; absent, `/panel/` answers 404. */
  readonly panel?: NodeApiPanelInput;
  readonly requestForce: Effect.Effect<void>;
  readonly requestStop: Effect.Effect<void>;
  /** A coordinator's `approval.respond`, admitted by its Project's grant; without it the Node denies the coordinator that call. */
  readonly respondAsCoordinator?: (
    parameters: ApprovalRespondParameters,
  ) => Effect.Effect<ApprovalRespondResult, NodeRuntimeError>;
  /** Test seam: the versions served; absent, the supported window. */
  readonly supportedProtocolVersions?: readonly string[];
};

/** What a coordinator request changes: a Session, or a turn that resolves to its owning Session. */
export type CoordinatedTarget =
  { readonly sessionId: string } | { readonly turnId: string };

/**
 * Where one listener binds. Loopback takes a free port, first trying the
 * `preferredPort` it served on before; a reach listener takes the
 * private-network address and admits the operator's bearer and nothing else.
 */
export type ListenerBind = {
  readonly host: string;
  readonly port: number;
  readonly preferredPort?: number;
  readonly reach: boolean;
};

type RequestRunner = (effect: Effect.Effect<void, unknown>) => unknown;

export type RequestAdmission = {
  readonly awaitIdle: Effect.Effect<void>;
  readonly connections: Semaphore.Semaphore;
  readonly dropPipeline: (request: IncomingMessage, socket: Socket) => void;
  readonly forceTeardown: Effect.Effect<void>;
  readonly handshakes: Semaphore.Semaphore;
  readonly headers: Effect.Success<typeof makeNodeApiHeaderDeadline>;
  readonly nonControl: Semaphore.Semaphore;
  readonly observations: Semaphore.Semaphore;
  readonly panelTickets: PanelTickets;
  readonly run: RequestRunner;
  readonly terminalWaits: Semaphore.Semaphore;
  readonly unarySockets: WeakSet<Socket>;
};

export type RequestContext = {
  readonly admission: RequestAdmission;
  readonly bind: ListenerBind;
  readonly input: NodeApiServerInput;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};
