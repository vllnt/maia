import { createHash, timingSafeEqual } from "node:crypto";
import { isAbsolute } from "node:path";

import { Data, Effect, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import type {
  SecretCustody,
  SecretRef,
  SecretStoreService,
} from "./service.js";

/** The Keychain service every Maia secret item names; the account tells them apart. */
export const KEYCHAIN_SERVICE = "maia.node.secret.v1";
const ENCODING_VERSION = 1;
const DIGEST_BYTES = 32;
const MAXIMUM_VALUE_BYTES = 2048;
const MAXIMUM_NAME_BYTES = 128;
const MAXIMUM_STORE_ID_BYTES = 64;
const MAXIMUM_PATH_BYTES = 512;
/** `security -i` reads one line of about 4 KiB; the command stays under it. */
const MAXIMUM_COMMAND_BYTES = 4000;

const EXIT_LOCKED = 36;
const EXIT_NOT_FOUND = 44;
const EXIT_DUPLICATE = 45;
const EXIT_NO_KEYCHAIN = 50;
const EXIT_REJECTED = 1;

/**
 * Why a Keychain operation failed. The first group comes from the tool's exit
 * code, the second from how the tool ran, the third from the store's own
 * checks. Details of the tool's output never travel with a problem.
 */
export type KeychainProblem =
  | "corrupt"
  | "host_failed"
  | "locked"
  | "mismatch"
  | "missing"
  | "not_found"
  | "output_limit"
  | "rejected"
  | "timeout"
  | "tool_unavailable"
  | "uncertain";

export class KeychainFailure extends Data.TaggedError("KeychainFailure")<{
  readonly problem: KeychainProblem;
}> {}

/** What `security -i` answered to one command line. */
export type KeychainReply = {
  readonly exitCode: number;
  readonly stdout: string;
};

/**
 * Sends one command line to `security -i` and returns its exit code and
 * stdout. A `tool_unavailable` failure means the runner sent nothing; any
 * other failure leaves the command's effect unknown.
 */
export type KeychainRun = (
  command: string,
) => Effect.Effect<KeychainReply, KeychainFailure>;

type KeychainStoreInput = {
  /** The one keychain file every command names; a login keychain or a test one. */
  readonly keychainPath: string;
  readonly run: KeychainRun;
  /** Tells this profile's items from every other profile's in the same keychain. */
  readonly storeId: string;
};

const MESSAGES: Readonly<Record<KeychainProblem, string>> = {
  corrupt:
    "A Keychain item failed its integrity check and was left untouched. Investigate the Maia keychain before entering the secret again.",
  ["host_failed"]:
    "The macOS security tool ended abnormally. Check that /usr/bin/security runs, then retry.",
  locked:
    "The Maia keychain is locked or missing. Unlock it with 'security unlock-keychain', or recover the profile if it was reset, then retry.",
  mismatch:
    "The Keychain returned a different value than was written. The item was left untouched; investigate the Maia keychain.",
  missing:
    "The Maia keychain is missing, so nothing was stored or read. If it was removed or reset, the profile needs recovery: restore it, or enter the secret again through its owning command.",
  ["not_found"]:
    "The secret is not in the Maia keychain. If the keychain was reset, the profile needs recovery: enter the secret again through its owning command.",
  ["output_limit"]:
    "The macOS security tool printed more than its output limit.",
  rejected:
    "The macOS security tool refused the command. Check the Maia keychain path and this macOS version.",
  timeout:
    "The macOS security tool did not answer in time. A locked keychain can hold it at an unlock prompt: unlock it with 'security unlock-keychain', then retry.",
  ["tool_unavailable"]:
    "The macOS security tool is unavailable. Managed secrets need macOS with /usr/bin/security; use local mode elsewhere.",
  uncertain:
    "The Keychain did not confirm the write. Retry: the store checks the same item first and never replaces it.",
};

/**
 * The error a caller sees for a problem: a fixed repair message, never tool
 * output. A timeout or an unconfirmed write is worth a retry; no other problem is.
 */
export const keychainError = (problem: KeychainProblem): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    MESSAGES[problem],
    problem === "timeout" || problem === "uncertain",
  );

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/**
 * The Keychain account of a secret, one name for the tuple (encoding version,
 * store, scope, id, name). JSON keeps the parts apart and base64url keeps the
 * account safe to send on a command line.
 */
export const keychainAccount = (storeId: string, ref: SecretRef): string =>
  Buffer.from(
    JSON.stringify([ENCODING_VERSION, storeId, ref.scope, ref.id, ref.name]),
    "utf8",
  ).toString("base64url");

const accountDigest = (account: string): Buffer =>
  createHash("sha256").update(`${KEYCHAIN_SERVICE}\0${account}`).digest();

/** The stored text: version, a digest of the item's own name, then the value. */
const encodePayload = (account: string, value: Buffer): string =>
  Buffer.concat([
    Buffer.from([ENCODING_VERSION]),
    accountDigest(account),
    value,
  ]).toString("base64");

const sameBytes = (left: Buffer, right: Buffer): boolean =>
  left.byteLength === right.byteLength && timingSafeEqual(left, right);

/** The value in a payload, or nothing when the text is not this item's payload. */
const decodePayload = (account: string, text: string): Buffer | undefined => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) return undefined;
  const bytes = Buffer.from(text, "base64");
  if (bytes.toString("base64") !== text) return undefined;
  const header = bytes.subarray(1, 1 + DIGEST_BYTES);
  return bytes[0] === ENCODING_VERSION &&
    header.byteLength === DIGEST_BYTES &&
    sameBytes(header, accountDigest(account))
    ? bytes.subarray(1 + DIGEST_BYTES)
    : undefined;
};

const PATH_FORBIDDEN = /["\\\p{Cc}]/u;

const validKeychainPath = (path: string): boolean =>
  isAbsolute(path) &&
  Buffer.byteLength(path) <= MAXIMUM_PATH_BYTES &&
  !PATH_FORBIDDEN.test(path);

const validStoreId = (storeId: string): boolean =>
  Buffer.byteLength(storeId) <= MAXIMUM_STORE_ID_BYTES &&
  /^[\w.-]+$/u.test(storeId);

const namesFit = (ref: SecretRef): boolean =>
  [ref.id, ref.name].every((part) => {
    const bytes = Buffer.byteLength(part);
    return bytes >= 1 && bytes <= MAXIMUM_NAME_BYTES;
  });

const addCommand = (path: string, account: string, payload: string): string =>
  `add-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w ${payload} "${path}"\n`;

const findCommand = (path: string, account: string): string =>
  `find-generic-password -s ${KEYCHAIN_SERVICE} -a ${account} -w "${path}"\n`;

const infoCommand = (path: string): string => `show-keychain-info "${path}"\n`;

const problemOfExit = (exitCode: number): KeychainProblem => {
  if (exitCode === EXIT_LOCKED) return "locked";
  if (exitCode === EXIT_NOT_FOUND) return "not_found";
  if (exitCode === EXIT_NO_KEYCHAIN) return "missing";
  return exitCode === EXIT_REJECTED ? "rejected" : "host_failed";
};

const failWith = (
  problem: KeychainProblem,
): Effect.Effect<never, KeychainFailure> =>
  Effect.fail(new KeychainFailure({ problem }));

/** Reads one item's value, failing closed on anything but a whole payload of its own name. */
const readItem = (
  input: KeychainStoreInput,
  account: string,
): Effect.Effect<Buffer, KeychainFailure> =>
  input.run(findCommand(input.keychainPath, account)).pipe(
    Effect.flatMap(({ exitCode, stdout }) => {
      if (exitCode !== 0) return failWith(problemOfExit(exitCode));
      const value = stdout.endsWith("\n")
        ? decodePayload(account, stdout.slice(0, -1))
        : undefined;
      return value === undefined ? failWith("corrupt") : Effect.succeed(value);
    }),
  );

/**
 * One add in flight: the command, the value the item must hold, a read of the
 * same item and the runner. The read fails closed on a failed integrity check
 * and leaves any other failure `uncertain`.
 */
type PendingAdd = {
  readonly command: string;
  readonly expected: Buffer;
  readonly read: Effect.Effect<Buffer, KeychainFailure>;
  readonly run: KeychainRun;
};

/**
 * Checks what an add left behind by reading the same item. After an exit 0
 * the value must be ours; after a lost reply, a different value belongs to
 * another writer and stays untouched.
 */
const reconcile = (
  add: PendingAdd,
  addConfirmed: boolean,
): Effect.Effect<SecretCustody, KeychainFailure> =>
  add.read.pipe(
    Effect.flatMap((found) => {
      if (sameBytes(found, add.expected))
        return Effect.succeed("stored" as const);
      return addConfirmed
        ? failWith("mismatch")
        : Effect.succeed("kept" as const);
    }),
  );

const settleAdd = (
  add: PendingAdd,
  reply: KeychainReply,
): Effect.Effect<SecretCustody, KeychainFailure> => {
  if (reply.exitCode === 0) return reconcile(add, true);
  if (reply.exitCode === EXIT_DUPLICATE)
    return add.read.pipe(Effect.as("kept" as const));
  const problem = problemOfExit(reply.exitCode);
  return problem === "host_failed" ? reconcile(add, false) : failWith(problem);
};

/** Sends one add. When no reply arrives, reads the same item and never sends a second add. */
const addOnce = (
  add: PendingAdd,
): Effect.Effect<SecretCustody, KeychainFailure> =>
  add.run(add.command).pipe(
    Effect.matchEffect({
      onFailure: (failure) =>
        failure.problem === "tool_unavailable"
          ? Effect.fail(failure)
          : reconcile(add, false),
      onSuccess: (reply) => settleAdd(add, reply),
    }),
  );

const checkedAccount = (
  input: KeychainStoreInput,
  ref: SecretRef,
): Effect.Effect<string, NodeRuntimeError> =>
  namesFit(ref)
    ? Effect.succeed(keychainAccount(input.storeId, ref))
    : Effect.fail(
        invalid("A secret name is over the managed secret store's limit."),
      );

/**
 * The read an add falls back on. A failed integrity check keeps its problem;
 * any other failed read leaves the outcome `uncertain`.
 */
const readBack = (input: KeychainStoreInput, account: string) =>
  Effect.suspend(() => readItem(input, account)).pipe(
    Effect.mapError((failure) =>
      failure.problem === "corrupt"
        ? failure
        : new KeychainFailure({ problem: "uncertain" }),
    ),
  );

/** Checks the value and the names, then builds the one add for a secret. */
const prepareAdd = (
  input: KeychainStoreInput,
  ref: SecretRef,
  secret: Redacted.Redacted,
): Effect.Effect<PendingAdd, NodeRuntimeError> =>
  Effect.gen(function* () {
    const value = Buffer.from(Redacted.value(secret), "utf8");
    if (value.byteLength > MAXIMUM_VALUE_BYTES)
      return yield* Effect.fail(
        invalid(
          `The secret is over the ${String(MAXIMUM_VALUE_BYTES)}-byte limit of the managed secret store.`,
        ),
      );
    const account = yield* checkedAccount(input, ref);
    const command = addCommand(
      input.keychainPath,
      account,
      encodePayload(account, value),
    );
    if (Buffer.byteLength(command) > MAXIMUM_COMMAND_BYTES)
      return yield* Effect.fail(
        invalid("The secret does not fit one Keychain command."),
      );
    return {
      command,
      expected: value,
      read: readBack(input, account),
      run: input.run,
    };
  });

/**
 * Proves the named keychain exists before an add sends a secret. In a GUI
 * session `security` stores an item in the default keychain, and exits 0,
 * when the named file no longer exists; the read-back then misses the item, but the
 * secret already sits outside the Maia keychain. A keychain that vanishes
 * between this check and the add is the one gap left, and the read-back
 * still fails closed on it.
 */
const requireKeychain = (
  input: KeychainStoreInput,
): Effect.Effect<void, KeychainFailure> =>
  input
    .run(infoCommand(input.keychainPath))
    .pipe(
      Effect.flatMap(({ exitCode }) =>
        exitCode === 0 ? Effect.void : failWith(problemOfExit(exitCode)),
      ),
    );

const putSecret = (input: KeychainStoreInput) =>
  Effect.fn("KeychainSecretStore.put")(function* (
    ref: SecretRef,
    secret: Redacted.Redacted,
  ) {
    const add = yield* prepareAdd(input, ref, secret);
    return yield* requireKeychain(input).pipe(
      Effect.flatMap(() => addOnce(add)),
      Effect.mapError((failure) => keychainError(failure.problem)),
    );
  });

const getSecret = (input: KeychainStoreInput) =>
  Effect.fn("KeychainSecretStore.get")(function* (ref: SecretRef) {
    const account = yield* checkedAccount(input, ref);
    const value = yield* readItem(input, account).pipe(
      Effect.mapError((failure) => keychainError(failure.problem)),
    );
    return Redacted.make(value.toString("utf8"));
  });

/**
 * Secrets in one macOS keychain through `security -i`. `put` adds and never
 * replaces. When an add gets no answer, the store reads the same item and
 * never repeats, replaces or deletes. `get` returns a payload bound to the
 * item's own name and fails closed on anything else. The caller supplies the
 * runner, so every launch of the tool goes through the process manager.
 */
export const makeKeychainSecretStore = (
  input: KeychainStoreInput,
): Effect.Effect<SecretStoreService, NodeRuntimeError> => {
  if (!validKeychainPath(input.keychainPath))
    return Effect.fail(
      invalid(
        "The Keychain path must be an absolute path of at most 512 bytes.",
      ),
    );
  if (!validStoreId(input.storeId))
    return Effect.fail(invalid("The secret store identity is not valid."));
  return Effect.succeed({
    get: getSecret(input),
    maximumBytes: MAXIMUM_VALUE_BYTES,
    put: putSecret(input),
  });
};
