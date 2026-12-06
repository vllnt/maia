import {
  type LocalNodeCallParameters,
  type LocalNodeCallResult,
  type Session,
  type SessionShowResult,
  sessionSpawnConfirmParametersSchema,
  sessionSpawnPreviewParametersSchema,
} from "@maiaos/sdk";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import {
  fields,
  type NodeResultPresenter,
  type OutputContext,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  CliArgumentError,
  LOCAL_NODE,
  type OptionSpec,
  type ParsedOptions,
  parseOptionsWith,
  requirePositionals,
} from "../../command-line/input/index.js";
import {
  confirmParameters,
  readTwoPhaseMode,
  runTwoPhase,
  TWO_PHASE_FLAGS,
} from "../../command-line/two-phase/index.js";
import {
  type CliNodeCall,
  type CliNodeEffect,
  type CliNodeResult,
  commandIdentifier,
} from "../../local-node/index.js";

import type { EveryNode } from "./children.js";
import {
  readParentStanding,
  requireFreshChildren,
  type StandingDependencies,
} from "./standing.js";
import { linkChild } from "./supervision.js";

type Child = LocalNodeCallParameters<"session.spawn.preview">;
type Confirmed = LocalNodeCallResult<"session.spawn.confirm">;
type Preview = LocalNodeCallResult<"session.spawn.preview">;

/** What `session spawn` asks of a Node; naming it keeps the command out of the command-tree cycle. */
export type SpawnDependencies = StandingDependencies & {
  readonly call?: CliNodeCall;
  readonly showSession: (sessionId: string) => CliNodeEffect<SessionShowResult>;
};

/** The part of the CLI's context the spawn reads: where it writes, the Node it addresses, the Nodes it can bind and the read of every Node the session commands inject. */
export type SpawnContext = OutputContext & {
  readonly bindNode?: (name: string) => SpawnDependencies;
  readonly dependencies: SpawnDependencies;
  readonly everyNode?: EveryNode<StandingDependencies>;
  readonly node?: string;
};

/** The Node that creates the child, and how to call it. */
type Destination = { readonly call: CliNodeCall; readonly node: string };

/**
 * What a spawn reports: the child, the Node that holds it and the parent it
 * answers to. `unreachable`: the parent's Node cannot read the child's Node,
 * so the parent takes no wakes from it.
 */
type Spawned = {
  readonly delivery: Confirmed["delivery"];
  readonly executor?: string;
  readonly node: string;
  readonly parentNode?: string;
  readonly parentSessionId: string;
  readonly receiptId: string;
  readonly sessionId: string;
  readonly state: string;
  readonly unreachable?: true;
};

const SPAWN_OPTIONS: OptionSpec = {
  allowed: new Set([
    "--command-id",
    "--connection",
    "--harness",
    "--permission",
    "--to-node",
    "--workspace",
  ]),
  allowedFlags: new Set([...TWO_PHASE_FLAGS, "--host-authority"]),
  repeatable: new Set(),
};

/** A Session in one of these states is over; it spawns no more children (the Node checks a parent it holds the same way). */
const ENDED_STATES: ReadonlySet<Session["state"]> = new Set([
  "failed",
  "stopped",
]);

const requireOption = (
  options: ReadonlyMap<string, string>,
  name: `--${string}`,
): string => {
  const value = options.get(name);
  if (value === undefined)
    throw new CliArgumentError(`Option '${name}' is required.`);
  return value;
};

/**
 * The child the options describe, checked by the protocol schema before any
 * request leaves this machine. The parent and, without `--command-id`, the
 * command ID are placeholders that the run replaces.
 */
const readChild = ({ flags, options }: ParsedOptions): Child => {
  const permission = options.get("--permission");
  const hostAuthority = flags.has("--host-authority");
  if (permission !== undefined && !hostAuthority)
    throw new CliArgumentError(
      "Option '--permission' needs '--host-authority'.",
    );
  const connectionId = options.get("--connection");
  const checked = sessionSpawnPreviewParametersSchema.safeParse({
    commandId: options.get("--command-id") ?? "command_validate",
    ...(connectionId === undefined ? {} : { connectionId }),
    executor: requireOption(options, "--harness"),
    ...(hostAuthority ? { hostAuthority: true } : {}),
    parent: {
      children: { live: 0, total: 0 },
      depth: 0,
      role: "worker",
      sessionId: "session_validate",
    },
    ...(permission === undefined ? {} : { permission }),
    workspaceId: requireOption(options, "--workspace"),
  });
  if (!checked.success)
    throw new CliArgumentError(
      "Option '--harness' must be an executor id, '--workspace' and '--connection' IDs, and '--permission' a permission mode that harness defines.",
    );
  return checked.data;
};

/** The Node `--to-node` names, else the Node this command addresses, which holds the parent. */
const destinationOf = (
  context: SpawnContext,
  toNode: string | undefined,
): Destination => {
  const own = context.node ?? LOCAL_NODE;
  const node = toNode ?? own;
  const bound = node === own ? context.dependencies : context.bindNode?.(node);
  if (bound === undefined)
    throw new CliArgumentError("Spawning on another Node is unavailable here.");
  if (bound.call === undefined)
    throw new CliArgumentError("Session spawn is unavailable.");
  return { call: bound.call, node };
};

/** The host authority and permission mode a Session holds, as a request carries them. */
const grantOf = (
  session: Session,
): Omit<Child["parent"], "children" | "depth" | "role"> => ({
  sessionId: session.id,
  ...(session.containment === "none"
    ? {
        hostAuthority: true as const,
        ...(session.permission === undefined
          ? {}
          : { permission: session.permission }),
      }
    : {}),
});

/**
 * The grant the parent holds, read from the Node that holds the parent. A
 * destination Node that does not hold the parent cannot read it, so the
 * request carries it and that Node applies it as the ceiling.
 */
const parentGrant = (
  dependencies: SpawnDependencies,
  sessionId: string,
): CliNodeEffect<ReturnType<typeof grantOf>> =>
  Effect.map(dependencies.showSession(sessionId), (shown) => {
    if (!shown.ok) return shown;
    const { session } = shown.value;
    return ENDED_STATES.has(session.state)
      ? ({
          error: {
            code: "storage_conflict",
            message: `Session ${session.id} is ${session.state}; a Session that has ended cannot spawn children.`,
            retryable: false,
          },
          ok: false,
        } as const)
      : ({ ok: true, value: grantOf(session) } as const);
  });

/** Where the child lands, and the read of every Node that counts its parent's children. */
type Route = {
  readonly destination: Destination;
  readonly everyNode: EveryNode<StandingDependencies>;
};

const previewSpawn = (
  context: SpawnContext,
  { destination, everyNode }: Route,
  parsed: ParsedOptions,
): CliNodeEffect<Preview> => {
  requirePositionals(parsed.positionals, 1);
  const child = readChild(parsed);
  const sessionId = parsed.positionals[0] ?? "";
  return Effect.gen(function* () {
    const commandId = yield* commandIdentifier(
      parsed.options.get("--command-id"),
    );
    const parent = yield* parentGrant(context.dependencies, sessionId);
    if (!parent.ok) return parent;
    const standing = yield* readParentStanding(
      context.dependencies,
      everyNode,
      { destination: destination.node, sessionId },
    );
    if (!standing.ok) return standing;
    return yield* destination.call("session.spawn.preview", {
      ...child,
      commandId,
      parent: { ...parent.value, ...standing.value },
    });
  });
};

/** The Node that holds the parent, by name, which links a child on another Node to it (D-236). */
type Holder = {
  readonly dependencies: SpawnDependencies;
  readonly node: string;
};

/** Links a child created on another Node to its parent on the parent's Node; a link refused names the child, which exists. */
const linkedOnHolder = (
  holder: Holder,
  created: Spawned,
): Effect.Effect<CliNodeResult<Spawned>, never, SecureRandom.SecureRandom> =>
  created.node === holder.node
    ? Effect.succeed({ ok: true, value: created })
    : Effect.map(
        linkChild(holder.dependencies, {
          childSessionId: created.sessionId,
          node: created.node,
          parentSessionId: created.parentSessionId,
        }),
        (linked): CliNodeResult<Spawned> =>
          linked.ok
            ? {
                ok: true,
                value:
                  linked.value.unreachable === true
                    ? { ...created, parentNode: holder.node, unreachable: true }
                    : created,
              }
            : {
                error: {
                  ...linked.error,
                  message: `Child ${created.sessionId} was created on Node ${created.node}, but Node ${holder.node} did not link it to its parent, so a cancel cannot mark it orphaned: ${linked.error.message}`,
                },
                ok: false,
              },
      );

/**
 * Creates the child on the destination Node, which checks the grant against
 * the parent's again. The CLI first counts the parent's children on the other
 * Nodes again, and a count that moved since the preview refuses (D-332). A
 * child on another Node is then linked to its parent on the parent's Node.
 */
const confirmSpawn = (
  { destination, everyNode, holder }: Route & { readonly holder: Holder },
  preview: object,
): Effect.Effect<
  CliNodeResult<Spawned>,
  CliArgumentError,
  SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const confirmation = yield* confirmParameters(
      sessionSpawnConfirmParametersSchema,
      preview,
    );
    const { children, sessionId } = confirmation.parent;
    const fresh = yield* requireFreshChildren(
      everyNode,
      { destination: destination.node, sessionId },
      children,
    );
    if (!fresh.ok) return fresh;
    const created = yield* destination.call(
      "session.spawn.confirm",
      confirmation,
    );
    return created.ok
      ? yield* linkedOnHolder(holder, spawned(destination.node, created.value))
      : created;
  });

const spawned = (
  node: string,
  { delivery, parentSessionId, receipt, session }: Confirmed,
): Spawned => ({
  delivery,
  node,
  parentSessionId,
  receiptId: receipt.receiptId,
  sessionId: session.id,
  state: session.state,
  ...(session.executor === undefined
    ? {}
    : { executor: session.executor.kind }),
});

const grantText = ({
  hostAuthority,
  permission,
}: {
  readonly hostAuthority?: true;
  readonly permission?: string;
}): string =>
  hostAuthority === true
    ? `host authority${permission === undefined ? "" : `, ${permission}`}`
    : "sandbox";

/** What a person reads before confirming; the proof stays out of human text and in `--json`, for the confirmation. */
const previewText = (preview: Preview, node: string): string =>
  fields([
    ["Parent", preview.parent.sessionId],
    ["Parent grant", grantText(preview.parent)],
    ["Harness", preview.executor],
    ["Connection", preview.connectionId],
    ["Node", node],
    ["Workspace", preview.workspaceId],
    ["Child grant", grantText(preview)],
    ["Command", preview.commandId],
    ["Valid until", preview.validUntil],
  ]);

/** The command that registers the child's Node on the parent's Node, so the parent's wakes can read it. */
const registerHint = ({ node, parentNode = LOCAL_NODE }: Spawned): string =>
  `maia ${parentNode === LOCAL_NODE ? "" : `--node ${parentNode} `}node register <host> --name ${node}`;

const spawnedText = (result: Spawned): string =>
  fields([
    ["Session", result.sessionId],
    ["Parent", result.parentSessionId],
    ["Harness", result.executor],
    ["Node", result.node],
    ["State", result.state],
    ["Receipt", result.receiptId],
    ["Delivery", result.delivery],
    [
      "Parent wake",
      result.unreachable === true
        ? `none, Node ${result.parentNode ?? LOCAL_NODE} cannot read Node ${result.node}; register it there: ${registerHint(result)}`
        : undefined,
    ],
  ]);

const previewed = (
  node: string,
): NodeResultPresenter<
  Preview,
  { readonly command: "session.spawn.preview"; readonly result: Preview }
> => ({
  toResult: (value) => ({ command: "session.spawn.preview", result: value }),
  toText: ({ result }) => previewText(result, node),
});

const confirmed: NodeResultPresenter<
  Spawned,
  { readonly command: "session.spawn.confirm"; readonly result: Spawned }
> = {
  toResult: (value) => ({ command: "session.spawn.confirm", result: value }),
  toText: ({ result }) => spawnedText(result),
};

/** A piped preview carries the parent, harness, account, Workspace, grant and command ID; the Node to confirm on is the one thing to give again. */
const requirePipedNodeOnly = ({
  flags,
  options,
  positionals,
}: ParsedOptions): void => {
  if (
    positionals.length > 0 ||
    [...options.keys()].some((name) => name !== "--to-node") ||
    [...flags].some((flag) => flag !== "--confirm-stdin")
  )
    throw new CliArgumentError(
      "A piped preview carries its parent, harness, account, Workspace, grant and command ID: give '--confirm-stdin' with '--to-node' alone.",
    );
};

/**
 * `maia session spawn <session-id> --harness <executor-id> --workspace <id>
 * [--connection <connection-id>] [--to-node <name>] [--host-authority
 * [--permission <mode>]]`: a preview, then a confirmation that creates a
 * child Session on the executor in a Workspace of the destination Node,
 * linked to its parent. `--connection` names the account on that Node, a
 * gateway among them; without it the Node picks a vendor account. The child holds no
 * more host authority and no wider permission mode than the parent; the
 * destination Node checks that itself, against the grant read from the
 * parent's own Node. Nodes hold no credentials to each other (D-236).
 */
export const runSessionSpawn = (
  tokens: readonly string[],
  context: SpawnContext,
): Effect.Effect<number, CliArgumentError, SecureRandom.SecureRandom> => {
  const parsed = parseOptionsWith(tokens, SPAWN_OPTIONS);
  const mode = readTwoPhaseMode(parsed.flags, context);
  if (mode === "confirm-stdin") requirePipedNodeOnly(parsed);
  const destination = destinationOf(context, parsed.options.get("--to-node"));
  const { dependencies, everyNode, node } = context;
  if (everyNode === undefined)
    throw new CliArgumentError("Session spawn is unavailable.");
  const holder = { dependencies, node: node ?? LOCAL_NODE };
  return runTwoPhase({
    confirm: (preview) =>
      confirmSpawn({ destination, everyNode, holder }, preview),
    context,
    mode,
    preview: () => previewSpawn(context, { destination, everyNode }, parsed),
    prompt: {
      describe: (preview) => previewText(preview, destination.node),
      question: `Spawn this child Session on Node ${destination.node}?`,
    },
    writeConfirm: (result) => writeNodeResult(result, context, confirmed),
    writePreview: (result) =>
      writeNodeResult(result, context, previewed(destination.node)),
  });
};
