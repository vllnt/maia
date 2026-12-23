import { join } from "node:path";

import {
  MaiaClientError,
  type PairingRedeemResult,
  REMOTE_NODE_NAME_PATTERN,
} from "@maiaos/sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { LOCAL_NODE } from "../../command-line/input/index.js";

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

export const RECORD_VERSION = 1;
export const PRIVATE_DIRECTORY_MODE = 0o700;
export const PRIVATE_FILE_MODE = 0o600;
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

export const invalid = (message: string) =>
  new MaiaClientError("invalid_request", message);

/** A paired name follows the registry's rule, and `local` stays this machine's Node. */
export const requireName = (name: string) =>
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

/**
 * Where one profile keeps the Nodes it paired with:
 * `<Maia home>/clients/<profile>/nodes`, or none when the environment names neither
 * `MAIA_HOME` nor `HOME`: that run has paired no Node.
 */
export const directoryOf = (profile: string | undefined) =>
  Effect.map(
    Effect.option(maiaHome),
    Option.map((home) => join(home, "clients", profile ?? "default", "nodes")),
  );

const HOMELESS = invalid(
  "Neither MAIA_HOME nor HOME is set, so this client keeps no paired Node: set one and run the command again.",
);

/** The profile's folder, which a step that writes or connects needs. */
export const folderOf = (profile: string | undefined) =>
  Effect.flatMap(directoryOf(profile), (directory) =>
    Option.isSome(directory)
      ? Effect.succeed(directory.value)
      : Effect.fail(HOMELESS),
  );

export const pathsOf = (directory: string, name: string) => ({
  credential: join(directory, `${name}.credential`),
  record: join(directory, `${name}.json`),
});

export const unreadable = (name: string) =>
  invalid(
    `The files of paired Node ${name} are not as pairing wrote them, or other users can reach them: remove it with 'maia node pair remove ${name}' and pair it again.`,
  );

export const FOLDER_REFUSED = invalid(
  "This profile's folder of paired Nodes must be a folder of yours, not a link, closed to other users.",
);

/**
 * `path` as `type`, never a link, owned by this user and closed to other
 * users, or a failure: another user cannot swap in a file of their choice.
 */
export const privateEntry = (path: string, type: "Directory" | "File") =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* Effect.flip(files.readLink(path));
    const info = yield* files.stat(path);
    const owner = Option.getOrUndefined(info.uid);
    if (
      info.type !== type ||
      (info.mode & GROUP_OR_OTHER_ACCESS) !== 0 ||
      (type === "File" && Number(info.size) > MAX_FILE_BYTES) ||
      (typeof process.getuid === "function" && owner !== process.getuid())
    )
      return yield* Effect.fail("unsafe");
  });

/** A file of the paired Node `name`, read once `privateEntry` admits it. */
export const readPrivateFile = (path: string, name: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    yield* privateEntry(path, "File");
    return yield* files.readFileString(path);
  }).pipe(Effect.mapError(() => unreadable(name)));

export const readRecord = (path: string, name: string) =>
  readPrivateFile(path, name).pipe(
    Effect.flatMap(decodeRecord),
    Effect.map(({ version: _version, ...node }): PairedNode => node),
    Effect.mapError(() => unreadable(name)),
  );

/** The profile's folder, once `privateEntry` admits it. */
export const checkedFolder = (directory: string) =>
  privateEntry(directory, "Directory").pipe(
    Effect.mapError(() => FOLDER_REFUSED),
  );

export const exists = (path: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    return yield* Effect.orElseSucceed(files.exists(path), () => false);
  });
