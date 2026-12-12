import { isAbsolute } from "node:path";

import { Data, Effect, type FileSystem, Option, Redacted } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

import {
  type CredentialDirectory,
  credentialFileName,
  MAXIMUM_CREDENTIAL_BYTES,
  openCredentialDirectory,
} from "./credential-files.js";
import { MAXIMUM_DIRECTORY_BYTES } from "./marker.js";
import {
  MAXIMUM_VALUE_BYTES,
  namesFit,
  openPayload,
  sameBytes,
  sealPayload,
  secretAccount,
  validStoreId,
} from "./payload.js";
import type {
  SecretCustody,
  SecretRef,
  SecretStoreService,
} from "./service.js";
import type { ToolInvocation, ToolRun } from "./tool-runner.js";

/** The first systemd that seals a credential to one user (`systemd-creds --user`). */
const MINIMUM_SYSTEMD_MAJOR = 256;
const PROBE_BYTES = 16;

/** Every credential carries this name, and the tool refuses to open one under another name. */
const CREDENTIAL_NAME = "--name=maia.secret.v1";

/**
 * The three argument lists the store sends. The admission policy lists the
 * same three, and the runner test checks that every launch passes it.
 */
const VERSION_ARGUMENTS = ["--version"];
const ENCRYPT_ARGUMENTS = [
  "--user",
  CREDENTIAL_NAME,
  "--with-key=host",
  "encrypt",
  "-",
  "-",
];
const DECRYPT_ARGUMENTS = ["--user", CREDENTIAL_NAME, "decrypt", "-", "-"];

/**
 * Why a credentials operation failed. The tool's own output never travels
 * with a problem. `failed` is a tool that ran and refused; `unsupported` is a
 * tool too old for `--user`; `corrupt` is a file that does not hold this
 * item's payload.
 */
export type CredsProblem =
  | "corrupt"
  | "failed"
  | "host_failed"
  | "io"
  | "missing"
  | "output_limit"
  | "timeout"
  | "tool_unavailable"
  | "unsafe"
  | "unsupported";

export class CredsFailure extends Data.TaggedError("CredsFailure")<{
  readonly problem: CredsProblem;
}> {}

const MESSAGES: Readonly<Record<CredsProblem, string>> = {
  corrupt:
    "A stored secret failed its integrity check and was left untouched. Investigate the profile's secret-store directory before entering the secret again.",
  failed:
    "systemd-creds could not seal or open the secret. Check that 'systemd-creds --user' works for this user, that systemd-creds.socket is active, and that the host key, user name and machine ID are the ones that sealed the secret.",
  ["host_failed"]:
    "systemd-creds ended abnormally. Check that /usr/bin/systemd-creds runs, then retry.",
  io: "The secret files could not be read or written. Check the profile's secret-store directory and retry.",
  missing:
    "The secret is not in the profile's secret-store directory. If the directory was lost, restored on another host or moved, the profile needs recovery: enter the secret again through its owning command.",
  ["output_limit"]: "systemd-creds printed more than its output limit.",
  timeout:
    "systemd-creds did not answer in time. Check 'systemctl status systemd-creds.socket', then retry.",
  ["tool_unavailable"]:
    "systemd-creds is unavailable. Managed secrets on Linux need /usr/bin/systemd-creds from systemd 256 or later: an executable owned by root or by the user running the Node that no other user or shared group can write, with one link when that user owns it. Check 'ls -l /usr/bin/systemd-creds', then restart the Node.",
  unsafe:
    "A secret file or the secret-store directory is not private to this user (type, owner, mode or links), so it was not used. Restore it from a backup; Maia does not change its permissions.",
  unsupported:
    "systemd-creds is older than version 256 or did not report a version. Managed secrets on Linux need systemd 256 or later; upgrade systemd on this host.",
};

/**
 * The error a caller sees for a problem: a fixed repair message, never tool
 * output. A timeout is worth a retry; no other problem is.
 */
export const credsError = (problem: CredsProblem): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    MESSAGES[problem],
    problem === "timeout",
  );

const invalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const failWith = (problem: CredsProblem): Effect.Effect<never, CredsFailure> =>
  Effect.fail(new CredsFailure({ problem }));

/**
 * The major version in the first line of `systemd-creds --version`, such as
 * `systemd 259 (259.9-0ubuntu0.1)`, or nothing when the line is not that.
 */
export const parseSystemdMajor = (text: string): number | undefined => {
  const [firstLine = ""] = text.split("\n", 1);
  const match = /^systemd (\d{1,6})(?: .*)?$/u.exec(firstLine);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

/** A credential is base64 text, so the store never sends anything else to the tool. */
const credentialText = (bytes: Buffer): boolean =>
  bytes.byteLength > 0 &&
  bytes.byteLength <= MAXIMUM_CREDENTIAL_BYTES &&
  /^[\n+/=A-Za-z\d]+$/u.test(bytes.toString("latin1"));

type CredsStore = {
  readonly files: CredentialDirectory;
  readonly run: ToolRun;
  readonly storeId: string;
};

/** Runs the tool once and returns its stdout; a failed launch or a non-zero exit is a failure. */
const viaTool = (
  run: ToolRun,
  invocation: ToolInvocation,
): Effect.Effect<Buffer, CredsFailure> =>
  run(invocation).pipe(
    Effect.mapError(({ problem }) => new CredsFailure({ problem })),
    Effect.flatMap(({ exitCode, stdout }) =>
      exitCode === 0 ? Effect.succeed(stdout) : failWith("failed"),
    ),
  );

const viaFiles = <TValue>(
  files: Effect.Effect<TValue, { readonly problem: CredsProblem }>,
): Effect.Effect<TValue, CredsFailure> =>
  files.pipe(Effect.mapError(({ problem }) => new CredsFailure({ problem })));

const encrypt = (run: ToolRun, plaintext: Buffer) =>
  viaTool(run, { arguments_: ENCRYPT_ARGUMENTS, input: plaintext }).pipe(
    Effect.filterOrFail(
      credentialText,
      () => new CredsFailure({ problem: "failed" }),
    ),
  );

const decrypt = (run: ToolRun, credential: Buffer) =>
  viaTool(run, { arguments_: DECRYPT_ARGUMENTS, input: credential });

/** Opens one credential and returns the value when the payload carries this item's own name. */
const openSecret = (
  store: CredsStore,
  account: string,
  credential: Buffer,
): Effect.Effect<Buffer, CredsFailure> =>
  credentialText(credential)
    ? decrypt(store.run, credential).pipe(
        Effect.flatMap((payload) => {
          const value = openPayload(account, payload);
          return value === undefined
            ? failWith("corrupt")
            : Effect.succeed(value);
        }),
      )
    : failWith("corrupt");

const readSecret = (
  store: CredsStore,
  account: string,
): Effect.Effect<Buffer, CredsFailure> =>
  viaFiles(store.files.read(credentialFileName(account))).pipe(
    Effect.flatMap((found) =>
      Option.match(found, {
        onNone: () => failWith("missing"),
        onSome: (credential) => openSecret(store, account, credential),
      }),
    ),
  );

/**
 * Seals the value, then publishes the file. A lost reply from the tool
 * leaves nothing behind, so a retry is safe. When a file already holds the
 * name, the store opens it and keeps it when it holds this item's payload.
 */
const storeSecret = (
  store: CredsStore,
  account: string,
  value: Buffer,
): Effect.Effect<SecretCustody, CredsFailure> =>
  Effect.gen(function* () {
    const credential = yield* encrypt(store.run, sealPayload(account, value));
    const published = yield* viaFiles(
      store.files.publish({
        bytes: credential,
        fileName: credentialFileName(account),
      }),
    );
    if (published === "created") return "stored";
    yield* readSecret(store, account);
    return "kept";
  });

const checkedAccount = (
  store: CredsStore,
  ref: SecretRef,
): Effect.Effect<string, NodeRuntimeError> =>
  namesFit(ref)
    ? Effect.succeed(secretAccount(store.storeId, ref))
    : Effect.fail(
        invalid("A secret name is over the managed secret store's limit."),
      );

const putSecret = (store: CredsStore) =>
  Effect.fn("SystemdCredsSecretStore.put")(function* (
    ref: SecretRef,
    secret: Redacted.Redacted,
  ) {
    const value = Buffer.from(Redacted.value(secret), "utf8");
    if (value.byteLength > MAXIMUM_VALUE_BYTES)
      return yield* Effect.fail(
        invalid(
          `The secret is over the ${String(MAXIMUM_VALUE_BYTES)}-byte limit of the managed secret store.`,
        ),
      );
    const account = yield* checkedAccount(store, ref);
    return yield* storeSecret(store, account, value).pipe(
      Effect.mapError(({ problem }) => credsError(problem)),
    );
  });

/** The service over an opened credential directory: a platform store, so it holds secrets set by name. */
const serviceOf = (store: CredsStore): SecretStoreService => ({
  get: getSecret(store),
  holdsNamedSecrets: true,
  maximumBytes: MAXIMUM_VALUE_BYTES,
  put: putSecret(store),
});

const getSecret = (store: CredsStore) =>
  Effect.fn("SystemdCredsSecretStore.get")(function* (ref: SecretRef) {
    const account = yield* checkedAccount(store, ref);
    const value = yield* readSecret(store, account).pipe(
      Effect.mapError(({ problem }) => credsError(problem)),
    );
    return Redacted.make(value.toString("utf8"));
  });

const PROBE_REF: SecretRef = {
  id: "activation",
  name: "probe",
  scope: "store",
};

/** Proves the tool supports `--user`: the version is high enough and one value survives a seal and an open. */
const probeTool = (
  store: CredsStore,
  sample: Buffer,
): Effect.Effect<void, CredsFailure> => {
  const account = secretAccount(store.storeId, PROBE_REF);
  return viaTool(store.run, {
    arguments_: VERSION_ARGUMENTS,
    input: Buffer.alloc(0),
  }).pipe(
    Effect.map((text) => parseSystemdMajor(text.toString("utf8"))),
    Effect.filterOrFail(
      (major) => major !== undefined && major >= MINIMUM_SYSTEMD_MAJOR,
      () => new CredsFailure({ problem: "unsupported" }),
    ),
    Effect.andThen(() => encrypt(store.run, sealPayload(account, sample))),
    Effect.flatMap((credential) => decrypt(store.run, credential)),
    Effect.filterOrFail(
      (payload) => {
        const value = openPayload(account, payload);
        return value !== undefined && sameBytes(value, sample);
      },
      () => new CredsFailure({ problem: "failed" }),
    ),
    Effect.asVoid,
  );
};

/** Quotes, backslashes and control characters grow when JSON escapes them, past the marker's bound. */
const DIRECTORY_FORBIDDEN = /["\\\p{Cc}]/u;

const validDirectory = (path: string): boolean =>
  isAbsolute(path) &&
  Buffer.byteLength(path) <= MAXIMUM_DIRECTORY_BYTES &&
  !DIRECTORY_FORBIDDEN.test(path);

const DIRECTORY_INTENT = {
  activate: "create",
  open: "existing",
  read: "read",
} as const;

export type SystemdCredsStoreInput = {
  /** The directory that holds the profile's credential files. */
  readonly directory: string;
  /**
   * `activate` is the first use of a profile: it creates the directory and
   * probes the tool. `open` is every later start: it needs the directory to
   * exist and runs no tool, so a stopped credentials service cannot stop the
   * Node; the launches that need a secret fail alone. `read` opens like `open`
   * for a process beside the Node, and changes nothing on disk.
   */
  readonly intent: "activate" | "open" | "read";
  readonly run: ToolRun;
  /** Tells this profile's items from every other profile's. */
  readonly storeId: string;
};

const activate = (store: CredsStore) =>
  SecureRandom.SecureRandom.pipe(
    Effect.flatMap((crypto) => crypto.randomBytes(PROBE_BYTES)),
    Effect.mapError(() => credsError("failed")),
    Effect.flatMap((sample) =>
      probeTool(store, Buffer.from(sample)).pipe(
        Effect.mapError(({ problem }) => credsError(problem)),
      ),
    ),
  );

/**
 * Secrets as systemd-creds credentials in one directory. The Node owns the
 * files and `systemd-creds --user` seals each secret to this user, with the
 * host key and no TPM. `put` publishes with a link that never replaces, and
 * on a name taken it opens the file already there before it says `kept`. A
 * file moved to another name fails its payload check. The caller supplies
 * the runner, so every launch of the tool goes through the process manager.
 */
export const makeSystemdCredsSecretStore = (
  input: SystemdCredsStoreInput,
): Effect.Effect<
  SecretStoreService,
  NodeRuntimeError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    if (!validStoreId(input.storeId))
      return yield* Effect.fail(
        invalid("The secret store identity is not valid."),
      );
    if (!validDirectory(input.directory))
      return yield* Effect.fail(
        invalid(
          `The secret-store directory must be an absolute path of at most ${String(MAXIMUM_DIRECTORY_BYTES)} bytes without quotes, backslashes or control characters.`,
        ),
      );
    const files = yield* openCredentialDirectory(
      input.directory,
      DIRECTORY_INTENT[input.intent],
    ).pipe(Effect.mapError(({ problem }) => credsError(problem)));
    const store = { files, run: input.run, storeId: input.storeId };
    if (input.intent === "activate") yield* activate(store);
    return serviceOf(store);
  });
