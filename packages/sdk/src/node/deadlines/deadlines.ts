import {
  type LocalNodeRequestMethod,
  MAX_TERMINAL_OBSERVER_WAIT_MS,
  type ProtocolRequestEnvelope,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";

/** What every Node API request gets unless it hashes a vendor binary. */
const DEFAULT_DEADLINE_MS = 5000;

/**
 * Operations that hash a vendor binary or launch a vendor process before they
 * reply. Planning snapshots and verifies the binary, applying verifies it
 * again, and a setup confirmation does both. Detect and the setup preview
 * hash an approved binary on a cache miss (`setup.ts` `approvalOf`). The
 * rest open `codex app-server`, whose launch verifies the approved digest:
 * login, usage refresh, discovery, history, adoption and the resume check
 * of an adopted Session. One pass over the 273 MB `claude` takes about 2 s on
 * a busy host, a plan about 5 s; 15 s is three times that. The client deadline
 * does not cancel Node work, so a request past it fails `outcome_unknown`
 * while the Node finishes. For the Codex launch paths the 15 s is a client
 * cutoff, not a Node bound. The executors reads are the exception: with
 * `refresh` they open `codex app-server` per account, and the Node ends the
 * pass at the 12 s fleet ask deadline, so 15 s lets it answer first. A CLI
 * install or update preview reads the npm registry, which the Node bounds at
 * 10 s, and checks the installed CLI's version. Methods
 * that sometimes skip the slow step stay in the map: the key is the method
 * alone.
 */
const HASHING_DEADLINE_MS = 15_000;
const HASHING_METHODS: ReadonlySet<LocalNodeRequestMethod> = new Set([
  "connection.detect",
  "connection.executors.list",
  "connection.executors.show",
  "connection.login.start",
  "connection.system.confirm",
  "connection.system.preview",
  "discovery.sessions.list",
  "harness.install.preview",
  "harness.update.preview",
  "integration.apply.antigravity",
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.apply.grok-cli",
  "integration.apply.maia-agent",
  "integration.apply.pi",
  "integration.plan.antigravity",
  "integration.plan.claude-code",
  "integration.plan.codex",
  "integration.plan.grok-cli",
  "integration.plan.maia-agent",
  "integration.plan.pi",
  "session.adopt.confirm",
  "session.adopt.preview",
  "session.history.read",
  "session.history.search",
  "session.resume",
] satisfies readonly LocalNodeRequestMethod[]);

/**
 * A usage refresh has its own Node probe deadline of 45 s
 * (`services/node/src/connection/usage/service.ts`, `PROBE_DEADLINE`); the
 * client outlasts it so the Node answers `probe_failed` first. The SDK cannot
 * import that constant: keep this above it.
 */
export const USAGE_DEADLINE_MS = 50_000;

/**
 * A CLI install or update runs npm, which the Node bounds at 5 min
 * (`services/node/src/connection/install/npm.ts`, `INSTALL_TIMEOUT`), then
 * approves the new binary. The client outlasts both so the Node answers
 * first. The SDK cannot import that constant: keep this above it.
 */
export const HARNESS_CHANGE_DEADLINE_MS = 360_000;
const HARNESS_CHANGE_METHODS: ReadonlySet<LocalNodeRequestMethod> = new Set([
  "harness.install.confirm",
  "harness.update.confirm",
] satisfies readonly LocalNodeRequestMethod[]);

/**
 * Finishing a Claude Code sign-in waits for the CLI to exchange the code and
 * then asks it for its status, which the Node bounds at 20 s in all
 * (`services/node/src/connection/usage/claude-login.ts`); the client outlasts
 * it so the Node answers first. Keep this above it.
 */
export const LOGIN_COMPLETE_DEADLINE_MS = 35_000;

/**
 * A Node snapshot copies the whole database (at most 512 MiB) through SQLite,
 * rewrites the copy without stored terminal output and hashes it; the
 * restore preview hashes it again, and the restore confirmation hashes and
 * copies it. Each pass over the largest store takes tens of seconds on a
 * busy host; five minutes leaves room for two.
 */
export const SNAPSHOT_DEADLINE_MS = 300_000;
const SNAPSHOT_METHODS: ReadonlySet<LocalNodeRequestMethod> = new Set([
  "node.snapshot.create",
  "node.snapshot.restore.confirm",
  "node.snapshot.restore.preview",
] satisfies readonly LocalNodeRequestMethod[]);

/** A terminal wait bounds itself at `MAX_TERMINAL_OBSERVER_WAIT_MS`; outlast it so the Node answers `timeout` first. */
export const TERMINAL_WAIT_DEADLINE_MS = MAX_TERMINAL_OBSERVER_WAIT_MS + 5000;

/**
 * A person's interrupt waits for the runtime to confirm it stopped the turn.
 * The Node bounds that wait at its 6.9 s stop window, then stops the worker
 * and waits up to 3.1 s for it to end (`services/node/src/harness/codex/session/session.ts`,
 * `STOP_WINDOW_MS` and `STOP_TEARDOWN_MS`, whose test checks this stays at
 * least 5 s above both); the client outlasts it so the Node answers first.
 */
export const TURN_INTERRUPT_DEADLINE_MS = 15_000;

const methodOf = ({ payload }: ProtocolRequestEnvelope<unknown>): unknown =>
  typeof payload === "object" && payload !== null && "method" in payload
    ? payload.method
    : undefined;

const READ_METHODS: ReadonlySet<string> = new Set(
  MAIA_FEATURE_OPERATIONS.filter(({ policy }) => policy.risk === "read").map(
    ({ method }) => method,
  ),
);

/** Whether the request is a read: its operation commits nothing, so a failed attempt leaves nothing to reconcile. */
export const isReadRequest = (
  envelope: ProtocolRequestEnvelope<unknown>,
): boolean => {
  const method = methodOf(envelope);
  return typeof method === "string" && READ_METHODS.has(method);
};

/** The time one Node API request may take, by its method. */
export const requestDeadlineMs = (
  envelope: ProtocolRequestEnvelope<unknown>,
): number => {
  const method = methodOf(envelope);
  if (method === ("connection.usage.show" satisfies LocalNodeRequestMethod))
    return USAGE_DEADLINE_MS;
  if (method === ("connection.login.complete" satisfies LocalNodeRequestMethod))
    return LOGIN_COMPLETE_DEADLINE_MS;
  if (method === ("terminal.wait" satisfies LocalNodeRequestMethod))
    return TERMINAL_WAIT_DEADLINE_MS;
  if (method === ("turn.interrupt" satisfies LocalNodeRequestMethod))
    return TURN_INTERRUPT_DEADLINE_MS;
  if (HARNESS_CHANGE_METHODS.has(method as LocalNodeRequestMethod))
    return HARNESS_CHANGE_DEADLINE_MS;
  if (SNAPSHOT_METHODS.has(method as LocalNodeRequestMethod))
    return SNAPSHOT_DEADLINE_MS;
  return HASHING_METHODS.has(method as LocalNodeRequestMethod)
    ? HASHING_DEADLINE_MS
    : DEFAULT_DEADLINE_MS;
};

/** Extra time the SSH bridge allows beyond the loopback request it forwards. */
const BRIDGE_MARGIN_MS = 10_000;

/** The bridge's deadline: always longer than the request it carries. */
export const bridgeDeadlineMs = (
  envelope: ProtocolRequestEnvelope<unknown>,
): number => requestDeadlineMs(envelope) + BRIDGE_MARGIN_MS;
