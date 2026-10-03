import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import {
  ownershipProblem,
  PRIVATE_GROUP_SHELL_FUNCTION,
  readPosixUser,
  USER_WRITES_ONLY_SHELL_FUNCTION,
  userPrivateGroupId,
} from "./private-group.js";

const root = mkdtempSync(join(tmpdir(), "maia-private-group-"));
afterAll(() => {
  rmSync(root, { force: true, recursive: true });
});

const runShell = (script: string) =>
  spawnSync("/bin/sh", ["-c", script], { encoding: "utf8" });

const PASSWD = "root:x:0:0::/root:/bin/sh\nu:x:1000:1000::/home/u:/bin/bash\n";
const GROUP = "root:x:0:\nsudo:x:27:u\nu:x:1000:\n";

/** One rule: every case runs through the TypeScript and shell forms (testing/private-group-test.c runs it for the Linux host). */
const GROUP_CASES: readonly {
  readonly expected?: number;
  readonly gid: number;
  readonly group: string;
  readonly name: string;
  readonly passwd: string;
  readonly user: string;
}[] = [
  {
    expected: 1000,
    gid: 1000,
    group: GROUP,
    name: "a group named after the user, no other member",
    passwd: PASSWD,
    user: "u",
  },
  {
    expected: 1000,
    gid: 1000,
    group: "u:x:1000:u\n",
    name: "the user listed as its own member",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "u:x:1000:v\n",
    name: "another member",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "u:x:1000:u,v\n",
    name: "the user and another member",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "u:x:1000:\nshared:x:1000:\n",
    name: "a second group with the same gid",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "staff:x:1000:\n",
    name: "a primary group with another name",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "root:x:0:\n",
    name: "a gid the group file lacks",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: GROUP,
    name: "another user with the same primary group",
    passwd: `${PASSWD}v:x:1001:1000::/home/v:/bin/sh\n`,
    user: "u",
  },
  {
    gid: 1000,
    group: GROUP,
    name: "no user name",
    passwd: PASSWD,
    user: "",
  },
  {
    gid: 1000,
    group: "u:x: 1000:\n",
    name: "a gid field with a space",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "u:x:1000:u,\n",
    name: "a member list ending in a comma",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: "u:x:1000:\r\n",
    name: "a CRLF line end",
    passwd: PASSWD,
    user: "u",
  },
  {
    expected: 1000,
    gid: 1000,
    group: "u:x:01000:\n",
    name: "a gid with a leading zero",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: `${GROUP}#u:x:1000:\n`,
    name: "a commented duplicate",
    passwd: PASSWD,
    user: "u",
  },
  {
    gid: 1000,
    group: GROUP,
    name: "a commented passwd entry with the same primary gid",
    passwd: `${PASSWD}#v:x:1001:1000::/home/v:/bin/sh\n`,
    user: "u",
  },
  {
    gid: 1000,
    group: "1000:x:1000:\n",
    name: "a numeric user name compared as text",
    passwd: "1e3:x:1000:1000::/home/u:/bin/sh\n",
    user: "1e3",
  },
];

const shellPrivateGroup = (input: (typeof GROUP_CASES)[number]) => {
  const directory = mkdtempSync(join(root, "etc-"));
  writeFileSync(join(directory, "passwd"), input.passwd);
  writeFileSync(join(directory, "group"), input.group);
  const result = runShell(
    [
      PRIVATE_GROUP_SHELL_FUNCTION,
      `private_gid '${directory}/passwd' '${directory}/group' '${input.user}' '${String(input.gid)}'`,
    ].join("\n"),
  );
  return result.status === 0 ? Number(result.stdout) : undefined;
};

describe("the user's private group", () => {
  it.each(GROUP_CASES)("$name", (input) => {
    expect(userPrivateGroupId(input)).toBe(input.expected);
    expect(shellPrivateGroup(input)).toBe(input.expected);
  });
});

const USER = { privateGroupId: 1000, uid: 1000 };

const OWNERSHIP_CASES: readonly {
  readonly accepted: boolean;
  readonly gid: number;
  readonly mode: number;
  readonly uid: number;
  readonly user: { readonly privateGroupId?: number; readonly uid: number };
}[] = [
  { accepted: true, gid: 1000, mode: 0o755, uid: 1000, user: USER },
  { accepted: true, gid: 1000, mode: 0o775, uid: 1000, user: USER },
  { accepted: true, gid: 1000, mode: 0o4775, uid: 1000, user: USER },
  { accepted: true, gid: 1000, mode: 0o775, uid: 0, user: USER },
  { accepted: true, gid: 27, mode: 0o755, uid: 0, user: USER },
  { accepted: false, gid: 27, mode: 0o775, uid: 1000, user: USER },
  { accepted: false, gid: 1000, mode: 0o775, uid: 1000, user: { uid: 1000 } },
  { accepted: false, gid: 1000, mode: 0o777, uid: 1000, user: USER },
  { accepted: false, gid: 1000, mode: 0o757, uid: 1000, user: USER },
  { accepted: false, gid: 1000, mode: 0o755, uid: 1001, user: USER },
];

const shellWritesOnly = (input: (typeof OWNERSHIP_CASES)[number]) =>
  runShell(
    [
      `uid=${String(input.user.uid)}; upg='${input.user.privateGroupId === undefined ? "" : String(input.user.privateGroupId)}'`,
      USER_WRITES_ONLY_SHELL_FUNCTION,
      `user_writes_only ${String(input.uid)} ${String(input.gid)} ${(input.mode & 0o7777).toString(8)}`,
    ].join("\n"),
  ).status === 0;

describe("who may write a path", () => {
  it.each(OWNERSHIP_CASES)(
    "uid $uid gid $gid mode $mode for $user is accepted: $accepted",
    (input) => {
      expect(ownershipProblem(input, input.user) === undefined).toBe(
        input.accepted,
      );
      expect(shellWritesOnly(input)).toBe(input.accepted);
    },
  );

  it("names a foreign owner before a write bit", () => {
    expect(ownershipProblem({ gid: 1000, mode: 0o777, uid: 1001 }, USER)).toBe(
      "foreign_owner",
    );
    expect(ownershipProblem({ gid: 27, mode: 0o775, uid: 1000 }, USER)).toBe(
      "writable_by_others",
    );
  });

  /** GNU `stat -c` on Linux; the same fields from BSD `stat -f` on macOS. */
  const STAT_FIELDS =
    process.platform === "darwin"
      ? 'o=$(stat -f %u -- "$f") g=$(stat -f %g -- "$f") m=$(stat -f %Lp -- "$f")'
      : 'o=$(stat -c %u -- "$f") g=$(stat -c %g -- "$f") m=$(stat -c %a -- "$f")';

  it.each([
    { accepted: true, mode: 0o755, privateGroup: "none" },
    { accepted: false, mode: 0o775, privateGroup: "none" },
    { accepted: true, mode: 0o775, privateGroup: "own" },
    { accepted: false, mode: 0o777, privateGroup: "own" },
    { accepted: false, mode: 0o757, privateGroup: "own" },
  ] as const)(
    "judges a real $mode file alike in both twins (private group: $privateGroup)",
    ({ accepted, mode, privateGroup }) => {
      const path = join(mkdtempSync(join(root, "file-")), "codex.js");
      writeFileSync(path, "#!/usr/bin/env node\n");
      chmodSync(path, mode);
      const metadata = statSync(path);
      // A test cannot join a real private group, so it names the file's own
      // group (the directory's group on BSD) as the private one.
      const user =
        privateGroup === "own"
          ? { privateGroupId: metadata.gid, uid: metadata.uid }
          : { uid: metadata.uid };
      expect(ownershipProblem(metadata, user) === undefined).toBe(accepted);
      const shell = runShell(
        [
          `uid=${String(user.uid)}; f='${path}'`,
          privateGroup === "own" ? `upg=${String(metadata.gid)}` : "upg=''",
          USER_WRITES_ONLY_SHELL_FUNCTION,
          STAT_FIELDS,
          'user_writes_only "$o" "$g" "$m"',
        ].join("\n"),
      );
      expect(shell.status === 0).toBe(accepted);
    },
  );
});

describe("the Node's own user", () => {
  it("reads its uid and the private group the account files give it", async () => {
    const user = await Effect.runPromise(readPosixUser);
    const gid = process.getgid?.() ?? -1;
    const expected = userPrivateGroupId({
      gid,
      group: readFileSync("/etc/group", "utf8"),
      passwd: readFileSync("/etc/passwd", "utf8"),
      user: userInfo().username,
    });
    expect(user).toEqual({
      ...(expected === undefined ? {} : { privateGroupId: expected }),
      uid: process.getuid?.(),
    });
  });
});
