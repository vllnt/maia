import type { ProtocolError } from "@maiaos/sdk";
import type {
  DiscoveredNodeApiEffectConnection,
  NodeApiEffectDiscoveryOptions,
  NodeBridge,
} from "@maiaos/sdk/node/effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

export type CliMutationRecovery = {
  readonly commandId: string;
  readonly profile?: string;
};

export type CliNodeResult<TValue> =
  | {
      readonly error: ProtocolError;
      readonly ok: false;
      readonly recovery?: CliMutationRecovery;
    }
  | { readonly ok: true; readonly value: TValue };

/**
 * What a command needs of a Node: its client and status. A local Node also
 * has a descriptor; a remote Node reached over the SSH bridge has none.
 */
export type CliNodeConnection = Pick<
  DiscoveredNodeApiEffectConnection,
  "client" | "status"
> & {
  /** A Session's attach stream over the bridge, when the remote Node's bridge carries it. */
  readonly attachSession?: NodeBridge["attachSession"];
};

/** Opens the Node a command addresses; the SDK's Effect discovery by default. */
export type CliNodeConnector = (
  options: NodeApiEffectDiscoveryOptions,
) => Effect.Effect<CliNodeConnection, unknown, SecureRandom.SecureRandom>;

/** A CLI identifier from the SecureRandom service: `<prefix>_` and 32 hexadecimal digits. */
export const newCliIdentifier = (
  prefix: "command" | "request",
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const uuid = yield* Effect.orDie(crypto.uuidV4());
    return `${prefix}_${uuid.replaceAll("-", "")}`;
  });

/** The caller's command ID, or a fresh one that a retry must reuse. */
export const commandIdentifier = (
  commandId: string | undefined,
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  commandId === undefined
    ? newCliIdentifier("command")
    : Effect.succeed(commandId);

/**
 * Parsed input whose `commandId` key is present but empty gets a fresh
 * command ID in the same key position; other input passes unchanged.
 */
export const fillCommandIdentifier = (
  input: unknown,
): Effect.Effect<unknown, never, SecureRandom.SecureRandom> =>
  typeof input === "object" &&
  input !== null &&
  "commandId" in input &&
  input.commandId === undefined
    ? Effect.map(newCliIdentifier("command"), (commandId) => ({
        ...input,
        commandId,
      }))
    : Effect.succeed(input);

/**
 * Where `maia mcp --worker` finds its Session: the credential file the Node
 * writes and rotates (D-478, G1) and the Node's exact loopback origin. The
 * arguments name a path, never the credential.
 */
export type SessionCredentialFile = {
  readonly origin: string;
  readonly path: string;
};

const MAX_INPUT_ISSUE_LENGTH = 512;

/**
 * Names the fields that failed, never their values (the protocol schemas do
 * not report input), so a coordinator can fix its call without guessing.
 */
const inputIssue = (error: unknown): string => {
  const text =
    Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
      ? error.message.replaceAll(/\s*\n\s*/gu, " ").trim()
      : "";
  if (text === "") return "";
  return `: ${text.length > MAX_INPUT_ISSUE_LENGTH ? `${text.slice(0, MAX_INPUT_ISSUE_LENGTH)}…` : text}`;
};

export const invalidNodeInput = <TValue>(
  schemaError?: unknown,
): Effect.Effect<CliNodeResult<TValue>> =>
  Effect.succeed({
    error: {
      code: "invalid_argument",
      message: `The command input is invalid${inputIssue(schemaError)}.`,
      retryable: false,
    },
    ok: false,
  });

export type ParameterSchema<TParameters> = {
  readonly safeParse: (
    input: unknown,
  ) =>
    | { readonly data: TParameters; readonly success: true }
    | { readonly error?: unknown; readonly success: false };
};

/** A Node operation of a command: never fails; its result carries the Node's error. */
export type CliNodeEffect<TValue> = Effect.Effect<
  CliNodeResult<TValue>,
  never,
  SecureRandom.SecureRandom
>;

/**
 * The revision a change expects: the one the person named, or else the one
 * `read` shows now. A named revision reads nothing. The Node still compares
 * the revision when it applies the change, so a target changed after the read
 * stays untouched and the call fails.
 */
export const revisionOrCurrent = <TShown>(
  named: string | undefined,
  read: () => CliNodeEffect<TShown>,
  revisionOf: (shown: TShown) => CliNodeResult<string>,
): CliNodeEffect<string> =>
  named === undefined
    ? Effect.map(read(), (shown) =>
        shown.ok ? revisionOf(shown.value) : shown,
      )
    : Effect.succeed({ ok: true, value: named });

/**
 * A change at the revision the person named, or else at the one `read` shows
 * now. After a conflict on a revision the command read itself, it reads once
 * more: when the revision moved, the message gives both revisions and the
 * command to run again, which reads anew. A conflict that leaves the revision
 * unchanged, and every conflict on a named revision, keeps the Node's own
 * message. `retry` is the whole command to run again. A caller whose command
 * takes an option that `retry` would leave out gives none, and the message
 * then names no command.
 */
export const changeAtRevision = <TShown, TValue>(
  named: string | undefined,
  input: {
    readonly change: (revision: string) => CliNodeEffect<TValue>;
    readonly read: () => CliNodeEffect<TShown>;
    readonly retry?: string;
    readonly revisionOf: (shown: TShown) => CliNodeResult<string>;
  },
): CliNodeEffect<TValue> =>
  Effect.gen(function* () {
    const { change, read, retry, revisionOf } = input;
    const expected = yield* revisionOrCurrent(named, read, revisionOf);
    if (!expected.ok) return expected;
    const changed = yield* change(expected.value);
    if (named !== undefined || changed.ok) return changed;
    if (changed.error.code !== "storage_conflict") return changed;
    const now = yield* revisionOrCurrent(undefined, read, revisionOf);
    if (!now.ok || now.value === expected.value) return changed;
    const again = retry === undefined ? "the command" : `'maia ${retry}'`;
    const message = `The revision changed after this command read it (${expected.value}, now ${now.value}). Run ${again} again.`;
    return { ...changed, error: { ...changed.error, message } };
  });

export type CliNodeOperationsOptions = {
  readonly connector?: CliNodeConnector;
  readonly discoveryOptions?:
    | Effect.Effect<NodeApiEffectDiscoveryOptions, unknown>
    | NodeApiEffectDiscoveryOptions;
  /** The connector reaches a remote Node (`--node`), which a Session may not address. */
  readonly remote?: boolean;
  readonly requireSession?: boolean;
  /** The Session's credential file in place of its launch environment. */
  readonly sessionFile?: SessionCredentialFile;
};

/** How dependencies bound on first use reach a Node: a profile and, for tests, a connector. */
export type CliNodeBinding = {
  readonly connector?: CliNodeConnector;
  readonly profile?: string;
  readonly remote?: boolean;
};
