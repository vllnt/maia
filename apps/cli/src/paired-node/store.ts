import { join } from "node:path";

import {
  MaiaClientError,
  type PairingRedeemResult,
  REMOTE_NODE_NAME_PATTERN,
} from "@maiaos/sdk";
import type { PairedNodeApiEffectConnection } from "@maiaos/sdk/node/effect";
import * as Config from "effect/Config";
import type * as Crypto from "effect/Crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { LOCAL_NODE } from "../command-line/index.js";

/**
 * A Node this client joined with a pairing code (N3, D-228): its exact origin
 * and what the redemption reported. The credential sits in a file of its own
 * beside the record, and nowhere else.
 */
export type PairedNode = {
  readonly clientId: string;
  readonly expiresAt: string;
  readonly name: string;
  readonly origin: string;
  readonly pairingId: string;
  readonly role: PairingRedeemResult["role"];
};

const RECORD_VERSION = 1;
const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const GROUP_OR_OTHER_ACCESS = 0o077;
const MAX_FILE_BYTES = 4096;

const recordSchema = Schema.Struct({
  clientId: Schema.String,
  expiresAt: Schema.String,
  name: Schema.String.check(Schema.isPattern(REMOTE_NODE_NAME_PATTERN)),
  origin: Schema.String,
  pairingId: Schema.String,
  role: Schema.Literals(["operator", "reader"]),
  version: Schema.Literal(RECORD_VERSION),
});
const decodeRecord = Schema.decodeUnknownEffect(
  Schema.fromJsonString(recordSchema),
);

const invalid = (message: string) =>
  new MaiaClientError("invalid_request", message);

/** A paired name follows the registry's rule, and `local` stays this machine's Node. */
const requireName = (name: string) =>
  REMOTE_NODE_NAME_PATTERN.test(name) && name !== LOCAL_NODE
    ? Effect.void
    : Effect.fail(
        invalid(
          `'${name}' cannot name a Node: use lowercase letters, digits and '-', and not 'local'.`,
        ),
      );

/** The Maia home: `MAIA_HOME`, else `~/.maia`. */
const maiaHome = Config.String("MAIA_HOME").pipe(
  Config.orElse(() =>
    Config.String("HOME").pipe(Config.map((home) => join(home, ".maia"))),
  ),
);

/** Where one profile keeps the Nodes it paired with: `<Maia home>/clients/<profile>/nodes`. */
const directoryOf = (profile: string | undefined) =>
  Effect.map(Effect.orDie(maiaHome), (home) =>
    join(home, "clients", profile ?? "default", "nodes"),
  );

const pathsOf = (directory: string, name: string) => ({
  credential: join(directory, `${name}.credential`),
  record: join(directory, `${name}.json`),
});

const unreadable = (path: string) =>
  invalid(
    `${path} is not a paired Node file this user alone can read: remove the Node with 'maia node pair remove' and pair it again.`,
  );

/** A file this user owns, closed to other users, and small: anything else fails closed. */
const readPrivateFile = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const info = yield* files.stat(path);
    const owner = Option.getOrUndefined(info.uid);
    if (
      info.type !== "File" ||
      (info.mode & GROUP_OR_OTHER_ACCESS) !== 0 ||
      Number(info.size) > MAX_FILE_BYTES ||
      (typeof process.getuid === "function" && owner !== process.getuid())
    )
      return yield* Effect.fail("unsafe");
    return yield* files.readFileString(path);
  }).pipe(Effect.mapError(() => unreadable(path)));

const readRecord = (path: string) =>
  readPrivateFile(path).pipe(
    Effect.flatMap(decodeRecord),
    Effect.map(({ version: _version, ...node }): PairedNode => node),
    Effect.mapError(() => unreadable(path)),
  );

const exists = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return yield* Effect.orElseSucceed(files.exists(path), () => false);
  });

/** The paired Node `name` of `profile`, or none when this client never paired one by that name. */
export const readPairedNode = (
  profile: string | undefined,
  name: string,
): Effect.Effect<
  Option.Option<PairedNode>,
  MaiaClientError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const { record } = pathsOf(yield* directoryOf(profile), name);
    if (!REMOTE_NODE_NAME_PATTERN.test(name) || !(yield* exists(record)))
      return Option.none();
    return Option.some(yield* readRecord(record));
  });

/** Every Node `profile` paired with, by name. */
export const listPairedNodes = (
  profile: string | undefined,
): Effect.Effect<
  readonly PairedNode[],
  MaiaClientError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* directoryOf(profile);
    if (!(yield* exists(directory))) return [];
    const entries = yield* files
      .readDirectory(directory)
      .pipe(Effect.mapError(() => unreadable(directory)));
    const names = entries
      .filter((entry) => entry.endsWith(".json"))
      .map((entry) => entry.slice(0, -".json".length))
      .filter((name) => REMOTE_NODE_NAME_PATTERN.test(name))
      .toSorted();
    return yield* Effect.forEach(names, (name) =>
      readRecord(pathsOf(directory, name).record),
    );
  });

/** Creates the profile's folder for this user alone, and refuses one other users can reach. */
const privateDirectory = (directory: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* files.makeDirectory(directory, {
      mode: PRIVATE_DIRECTORY_MODE,
      recursive: true,
    });
    const info = yield* files.stat(directory);
    if ((info.mode & GROUP_OR_OTHER_ACCESS) !== 0)
      return yield* Effect.fail("open to other users");
  }).pipe(
    Effect.mapError(() =>
      invalid(
        `${directory} must be a folder that belongs to you and is closed to other users.`,
      ),
    ),
  );

export type PairedNodeAddition = {
  readonly clientId: string;
  readonly code: string;
  readonly commandId: string;
  readonly name: string;
  readonly origin: string;
  readonly profile?: string;
};

const lost = (pairingId: string) =>
  new MaiaClientError(
    "outcome_unknown",
    `The pairing was redeemed but could not be saved: ask for pairing ${pairingId} to be revoked and pair again.`,
  );

/**
 * Writes the record through a path that must be new, with the owner's access
 * alone. A record this step cannot write takes the credential with it, and
 * the error names the pairing to revoke.
 */
const writeRecord = (paths: ReturnType<typeof pathsOf>, node: PairedNode) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* files
      .writeFileString(
        paths.record,
        `${JSON.stringify({ ...node, version: RECORD_VERSION })}\n`,
        { flag: "wx", mode: PRIVATE_FILE_MODE },
      )
      .pipe(
        Effect.catch(() =>
          files
            .remove(paths.credential)
            .pipe(
              Effect.ignore,
              Effect.andThen(Effect.fail(lost(node.pairingId))),
            ),
        ),
      );
  });

/** The profile's folder, ready for `name`: the folder is this user's alone and holds no Node by that name. */
const reserveName = (input: PairedNodeAddition) =>
  Effect.gen(function* () {
    yield* requireName(input.name);
    const directory = yield* directoryOf(input.profile);
    const paths = pathsOf(directory, input.name);
    yield* privateDirectory(directory);
    if ((yield* exists(paths.record)) || (yield* exists(paths.credential)))
      return yield* Effect.fail(
        invalid(
          `A Node is already paired as ${input.name}: remove it first with 'maia node pair remove ${input.name}'.`,
        ),
      );
    return paths;
  });

/**
 * Redeems the code at `origin` and keeps the Node as `name`: the SDK writes
 * the credential to a new file the owner alone can read, then the record goes
 * beside it. A name this profile paired already fails before the code does.
 */
export const addPairedNode = (
  input: PairedNodeAddition,
): Effect.Effect<
  PairedNode,
  MaiaClientError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const paths = yield* reserveName(input);
    const sdk = yield* Effect.promise(() => import("@maiaos/sdk/node/effect"));
    const { clientId, expiresAt, pairingId, role } =
      yield* sdk.redeemPairingToFileEffect({
        clientId: input.clientId,
        code: input.code,
        commandId: input.commandId,
        credentialPath: paths.credential,
        origin: input.origin,
      });
    const node: PairedNode = {
      clientId,
      expiresAt,
      name: input.name,
      origin: input.origin,
      pairingId,
      role,
    };
    yield* writeRecord(paths, node);
    return node;
  });

/**
 * Forgets the paired Node `name`: its record and credential leave this
 * machine. The pairing itself stays valid on that Node until a person there
 * revokes it or it expires.
 */
export const forgetPairedNode = (
  profile: string | undefined,
  name: string,
): Effect.Effect<PairedNode, MaiaClientError, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const paths = pathsOf(yield* directoryOf(profile), name);
    const node = yield* readPairedNode(profile, name);
    if (Option.isNone(node))
      return yield* Effect.fail(
        invalid(`No Node is paired as ${name}; see maia node list.`),
      );
    yield* Effect.forEach([paths.credential, paths.record], (path) =>
      files.remove(path, { force: true }),
    ).pipe(
      Effect.mapError(() =>
        invalid(`${name} could not be forgotten: its files stay in place.`),
      ),
    );
    return node.value;
  });

/** A connection is a coordinator's when it carries the mark; a paired credential acts for the person who paired it. */
const coordinatorDenied = (name: string) =>
  new MaiaClientError(
    "transport_failure",
    "a coordinator cannot use a paired credential",
    {
      remoteError: {
        code: "role_denied",
        message: `Node ${name} is paired, and a coordinator (maia mcp) cannot act through a person's pairing.`,
        retryable: false,
      },
    },
  );

/**
 * Connects to the paired Node `name` with its credential over HTTP, or none
 * when this client never paired one by that name. The Node admits the
 * operations of the pairing's role and refuses the rest.
 */
export const connectPairedNode = (input: {
  readonly coordinator: boolean;
  readonly name: string;
  readonly profile?: string;
}): Effect.Effect<
  Option.Option<PairedNodeApiEffectConnection>,
  MaiaClientError,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const node = yield* readPairedNode(input.profile, input.name);
    if (Option.isNone(node)) return Option.none();
    if (input.coordinator)
      return yield* Effect.fail(coordinatorDenied(input.name));
    const { credential } = pathsOf(
      yield* directoryOf(input.profile),
      input.name,
    );
    const secret = (yield* readPrivateFile(credential)).trim();
    const sdk = yield* Effect.promise(() => import("@maiaos/sdk/node/effect"));
    return Option.some(
      yield* sdk.connectPairedNodeApiEffect({
        credential: secret,
        origin: node.value.origin,
      }),
    );
  });
