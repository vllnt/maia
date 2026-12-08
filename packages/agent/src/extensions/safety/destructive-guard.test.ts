// The cases from an earlier private harness configuration extensions/pi-safety/destructive-guard.test.mjs
// at commit b90808fbd2e51301ab8351367c69c5166c44ead7 (D-069). The tests read
// every command as text and never run one.
import assert from "node:assert/strict";
import test from "node:test";

import { inspectDestructiveCommand } from "./destructive-guard.js";

const homeDirectory = "/home/ubuntu";

const inspect = (command: string, cwd = `${homeDirectory}/project`) =>
  inspectDestructiveCommand({
    command,
    cwd,
    homeDir: homeDirectory,
    uid: 1000,
  });

const assertBlocked = (command: string, cwd?: string) => {
  assert.deepEqual(
    inspect(command, cwd),
    {
      decision: "block",
      operation: command.includes("find") ? "find" : "rm",
      reasonCode: "PROTECTED_ROOT_ERASURE",
    },
    command,
  );
};

const assertAllowed = (command: string, cwd?: string) => {
  assert.deepEqual(inspect(command, cwd), { decision: "allow" }, command);
};

void test("blocks recursive deletion of protected roots", () => {
  assert.deepEqual(
    inspectDestructiveCommand({
      command: "rm -rf ~",
      cwd: "/Users/example/project",
      homeDir: "/Users/example",
      uid: 501,
    }),
    {
      decision: "block",
      operation: "rm",
      reasonCode: "PROTECTED_ROOT_ERASURE",
    },
  );
  assertBlocked("sudo rm --recursive /root");
  assertBlocked("find / -delete");
});

void test("allows unrelated, quoted, escaped and project-local commands", () => {
  [
    "npm test",
    "echo rm -rf /",
    "printf 'rm -rf /'",
    "rm -rf ./build",
    "rm -f /",
    "rm -rf '$HOME'",
    'rm -rf "~"',
    String.raw`rm -rf \$HOME`,
    "find ./build -delete",
    "find /root/project -delete",
    "find / -print",
    "env -C /tmp rm -rf .",
  ].forEach((command) => {
    assertAllowed(command);
  });
});

void test("blocks protected roots, home ancestors and relative targets", () => {
  [
    "rm -rf /",
    "/bin/rm -fr /root",
    "rm --recursive --force /home",
    "rm --recurs /root",
    "rm -R -- /home/ubuntu",
  ].forEach((command) => {
    assertBlocked(command);
  });
  assertBlocked("rm -rf .", homeDirectory);
  assertBlocked("rm -r ..", `${homeDirectory}/project`);
  assertBlocked("find .. -delete", `${homeDirectory}/project`);
  assertBlocked("find -delete", homeDirectory);
  assertBlocked("find /root -mindepth 1 -delete");
});

void test("blocks home expansions and whole-content forms", () => {
  [
    'rm -rf "$HOME"/*',
    "rm -rf ${HOME}",
    "rm -rf ~/*",
    "find $HOME/* -delete",
  ].forEach((command) => {
    assertBlocked(command);
  });
});

void test("unwraps sudo and env, including their directory options", () => {
  [
    "sudo -n env FOO=bar rm -rf /",
    "env -u TMPDIR sudo -u root rm --recursive /root",
    'env -S "rm -rf /"',
    "env --split-string='find /root -delete'",
    "env -C / rm -rf .",
    "env --chdir=/root rm -rf .",
    "env -C / find . -delete",
    'env -C / -S "rm -rf ."',
    "env -iC / rm -rf .",
    "env -iC/ find . -delete",
    "env -iu FOO rm -rf /",
    "env -f /dev/null rm -rf /",
    "env -a harmless rm -rf /",
    "env --file /dev/null find /root -delete",
    "env --argv0 harmless rm -rf /",
    "env --ignore-signal TERM rm -rf /",
    "env - rm -rf /",
    "env - FOO=1 rm -rf /",
  ].forEach((command) => {
    assertBlocked(command);
  });
});

void test("follows sudo login homes and directory changes", () => {
  [
    "sudo --chdir / rm -rf .",
    "sudo --chdir=/home/ubuntu rm -rf .",
    "sudo -D / find . -delete",
    "sudo -i rm -rf .",
    "sudo -u root -i find . -delete",
    "sudo -iu root rm -rf .",
    "sudo -iu ubuntu find . -delete",
    "sudo -iuroot rm -rf .",
    "sudo -u#1000 -i rm -rf .",
    "sudo -i -u#1000 find . -delete",
    "sudo -R / rm -rf /",
    "sudo --chroot / find /root -delete",
    "sudo --command-timeout 5 rm -rf /",
  ].forEach((command) => {
    assertBlocked(command);
  });
});

void test("inspects chained cd and nested shell commands", () => {
  [
    "echo safe && rm -rf /",
    "cd $HOME && rm -rf .",
    `bash -lc 'rm -rf "$HOME"'`,
    `bash -c "rm -rf '$HOME'"`,
    "bash -lc 'cd / && rm -rf .'",
    "cd -- / && rm -rf .",
    "cd -P /root && rm -rf .",
    'bash -c "cd -L /home/ubuntu; find . -delete"',
    "env -C / bash -c 'rm -rf .'",
    "sudo sh -c 'find /root -delete'",
  ].forEach((command) => {
    assertBlocked(command);
  });
  assertAllowed("cd /tmp && rm -rf .");
  assertAllowed("cd --bogus && rm -rf .", "/tmp/work");
});

void test("blocks a destructive command nested beyond the parser limit", () => {
  const nested = Array.from({ length: 6 }).reduce<string>(
    (command) =>
      `bash -c "${command.replaceAll("\\", "\\\\").replaceAll('"', String.raw`\"`)}"`,
    "rm -rf /",
  );
  assert.deepEqual(inspect(nested), {
    decision: "block",
    operation: "rm",
    reasonCode: "PARSER_DEPTH_EXCEEDED",
  });
});

void test("reads a long run of dashes in linear time", () => {
  const dashes = "-".repeat(100_000);
  const started = performance.now();
  assertAllowed(`rm ${dashes} x`);
  assertBlocked(`rm -rf / ${dashes}`);
  assert.ok(performance.now() - started < 1000);
});
