import { userInfo } from "node:os";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";

/**
 * Who may write an executable Maia launches: its owner, which must be the
 * user or root, and nobody else but the user's private group. Ubuntu's
 * user-private groups (umask 002) leave `~/.local/bin` and npm's files at
 * 775, yet the user alone can write them. The Node's vouch policy and the
 * remote probe apply this one rule: TypeScript here, and its shell twins
 * below for the probe, which runs on the host before any Node does.
 */

const GROUP_WRITE = 0o020;
const OTHER_WRITE = 0o002;

/** The user Maia checks a path for: its uid and its private group, if any. */
export type PosixUser = {
  readonly privateGroupId?: number;
  readonly uid: number;
};

export type PathOwnership = {
  readonly gid: number;
  readonly mode: number;
  readonly uid: number;
};

/** Why a path fails the rule: a foreign owner, or a writer besides the user. */
export type OwnershipProblem = "foreign_owner" | "writable_by_others";

export const ownershipProblem = (
  path: PathOwnership,
  user: PosixUser,
): OwnershipProblem | undefined => {
  if (path.uid !== user.uid && path.uid !== 0) return "foreign_owner";
  if ((path.mode & OTHER_WRITE) !== 0) return "writable_by_others";
  if ((path.mode & GROUP_WRITE) === 0) return undefined;
  return path.gid === user.privateGroupId ? undefined : "writable_by_others";
};

const entries = (text: string): readonly (readonly string[])[] =>
  text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split(":"));

const NUMERIC_ID = /^\d+$/u;

const hasId = (field: string | undefined, id: number): boolean =>
  field !== undefined && NUMERIC_ID.test(field) && Number(field) === id;

/**
 * The user's private group id, read from `/etc/passwd` and `/etc/group`
 * text: the group file lists the user's primary group once, under the
 * user's name, with no member but the user, and no other passwd entry
 * names it as primary group. Anything else, a directory-service group
 * included, has none, so its group write fails closed.
 */
export const userPrivateGroupId = (input: {
  readonly gid: number;
  readonly group: string;
  readonly passwd: string;
  readonly user: string;
}): number | undefined => {
  if (input.user.length === 0) return undefined;
  const groups = entries(input.group).filter((fields) =>
    hasId(fields[2], input.gid),
  );
  const group = groups[0];
  const members = group?.[3] ?? "";
  if (
    groups.length !== 1 ||
    group?.[0] !== input.user ||
    (members !== "" && members !== input.user)
  ) {
    return undefined;
  }
  const shared = entries(input.passwd).some(
    (fields) => hasId(fields[3], input.gid) && fields[0] !== input.user,
  );
  return shared ? undefined : input.gid;
};

const readText = (files: FileSystem.FileSystem, path: string) =>
  files.readFileString(path).pipe(Effect.option);

const privateGroupOf = Effect.fnUntraced(function* (gid: number) {
  const user = yield* Effect.try(() => userInfo().username).pipe(Effect.option);
  const files = yield* FileSystem.FileSystem;
  const passwd = yield* readText(files, "/etc/passwd");
  const group = yield* readText(files, "/etc/group");
  if (Option.isNone(user) || Option.isNone(passwd) || Option.isNone(group))
    return {};
  const privateGroupId = userPrivateGroupId({
    gid,
    group: group.value,
    passwd: passwd.value,
    user: user.value,
  });
  return privateGroupId === undefined ? {} : { privateGroupId };
});

/**
 * The Node's own user. An unreadable account file means no private group;
 * a platform without POSIX ids has no user to check for, so it fails.
 */
export const readPosixUser: Effect.Effect<PosixUser, NodeRuntimeError> =
  Effect.gen(function* () {
    if (
      typeof process.geteuid !== "function" ||
      typeof process.getegid !== "function"
    ) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          "The vouch policy needs POSIX user ids, which this platform lacks.",
        ),
      );
    }
    const uid = process.geteuid();
    return { ...(yield* privateGroupOf(process.getegid())), uid };
  }).pipe(Effect.provide(NodeFileSystem.layer));

/**
 * The shell twin of `userPrivateGroupId`:
 * `private_gid <passwd> <group> <user> <gid>` prints the gid when the
 * user's private group has it, and fails otherwise.
 */
export const PRIVATE_GROUP_SHELL_FUNCTION = [
  "private_gid() {",
  '  [ -n "$3" ] && [ -n "$4" ] || return 1',
  `  u="$3" g="$4" awk -F: '$3 ~ /^[0-9]+$/ && $3 == ENVIRON["g"] + 0 { n++; if ($1 != ENVIRON["u"] "" || ($4 != "" && $4 != ENVIRON["u"] "")) bad = 1 } END { exit (n == 1 && !bad) ? 0 : 1 }' "$2" || return 1`,
  `  u="$3" g="$4" awk -F: '$4 ~ /^[0-9]+$/ && $4 == ENVIRON["g"] + 0 && $1 != ENVIRON["u"] "" { bad = 1 } END { exit bad ? 1 : 0 }' "$1" || return 1`,
  "  printf '%s' \"$4\"",
  "}",
].join("\n");

/**
 * The shell twin of `ownershipProblem(...) === undefined`:
 * `user_writes_only <owner uid> <gid> <octal mode>` against the caller's
 * `$uid` and `$upg` (the private gid, empty for none).
 */
export const USER_WRITES_ONLY_SHELL_FUNCTION =
  'user_writes_only() { { [ "$1" = "$uid" ] || [ "$1" = 0 ]; } && [ $(( 0$3 & 002 )) -eq 0 ] && { [ $(( 0$3 & 020 )) -eq 0 ] || { [ -n "$upg" ] && [ "$2" = "$upg" ]; }; }; }';
