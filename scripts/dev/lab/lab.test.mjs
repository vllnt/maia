import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import fs from "node:fs";
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline";
import test, { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";

import {
  processIsAlive,
  profileTemporaryDirectory,
  writeIsolation,
} from "../isolation.mjs";
import { portBlock } from "../worktree/ports.mjs";

import {
  launchNode,
  parseLabArguments,
  prepareNode,
  purgeLab,
  runLab,
  startNodes,
  startSshd,
  stopLabNode,
  stopNode,
  stopSshd,
} from "./lab.mjs";
import { bindCli, writeLabMaia } from "./nodes/cli.mjs";
import {
  assertKeyCommand,
  keyFailure,
  readLabConfiguration,
  scrubLabEnvironment,
  storeKey,
} from "./nodes/connect.mjs";
import { pick } from "./nodes/json.mjs";
import {
  assertNodeDirectories,
  assertNoSymlinks,
  assertRuntimeDirectory,
  assertSocketPaths,
  busyLabNode,
  inheritedEnvironment,
  labBins,
  labDirectories,
  labEnvironment,
  labLock,
  labNodePaths,
  labRoot,
  labSshPaths,
  labStateHome,
  loginRuntime,
  makeDirectory,
  othersCanWrite,
  planLab,
  portShares,
  readLab,
  userPrivateGroupId,
  writeLab,
  writeLeaf,
} from "./nodes/record.mjs";
import { openSsh, prepareSsh } from "./nodes/ssh.mjs";
import {
  delegatesCgroups,
  labSshdUnit,
  labUnit,
  nodeUnitProperties,
  startUnit,
  stopUnit,
  unitArguments,
  unitEnded,
} from "./nodes/unit.mjs";

const sentinel = "sentinel-lab-key-0123456789abcdef";

/** A checkout folder in a new private folder, since the lab refuses a checkout under a folder anyone can write, such as /tmp. @param {import("node:test").TestContext} t */
const sandboxRoot = (t, checkout = "checkout") => {
  const sandbox = realpathSync(mkdtempSync(join(tmpdir(), "maia-lab-test-")));
  t.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const root = join(sandbox, checkout);
  mkdirSync(root);
  return root;
};

/** Sets an environment variable for the test, then restores it. @param {import("node:test").TestContext} t @param {string} name @param {string} value */
const setEnvironment = (t, name, value) => {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = previous;
  });
};

/** @param {string} path @param {string} body @param {number} [mode] */
const writeExecutable = (path, body, mode = 0o700) => {
  writeFileSync(path, body, { mode });
  chmodSync(path, mode);
};

/** A one-Node lab, whose profile and unit name the digest of its root, so the units of two sandboxes never meet. @param {string} root @param {string} [temporary] @param {string} [runtimeDirectory] */
const oneLab = (root, temporary = "/lab/tmp", runtimeDirectory) =>
  planLab({ count: 1, root, runtimeDirectory, tmpdir: temporary });

/** A short folder of yours at mode 0700, standing in for /run/user/<uid> as the one runtime folder the lab accepts, removed after the test. @param {import("node:test").TestContext} t */
const privateRuntime = (t) => {
  const folder = mkdtempSync(join(tmpdir(), "l-"));
  t.mock.method(loginRuntime, "steps", () => [folder]);
  t.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return folder;
};

/** A one-Node lab of a sandbox checkout, with its own TMPDIR and a private XDG runtime directory, as a Linux lab records. @param {import("node:test").TestContext} t @param {string} root */
const sandboxLab = (t, root) =>
  oneLab(root, join(root, "tmp"), privateRuntime(t));

/** A Node's state home, which a lab with an XDG runtime directory has. @param {import("./nodes/record.mjs").LabNode} node @param {import("./nodes/record.mjs").Lab} lab */
const stateHomeOf = (node, lab) => {
  const home = labStateHome(node, lab);
  assert.ok(home !== undefined);
  return home;
};

/** @param {import("./nodes/record.mjs").Lab} lab */
const firstNode = (lab) => {
  const [node] = lab.nodes;
  assert.ok(node !== undefined);
  return node;
};

/**
 * A recorded lab of one Node, started under a sandbox temporary folder whose
 * runtime directory exists.
 * @param {import("node:test").TestContext} t
 */
const stagedLab = (t, checkout = "checkout") => {
  const root = sandboxRoot(t, checkout);
  const lab = sandboxLab(t, root);
  const node = firstNode(lab);
  const { runtime } = labDirectories(node, lab);
  mkdirSync(runtime, { recursive: true });
  writeLab(root, lab);
  return { lab, node, root, runtime };
};

/** A pid of a process that has exited. */
const deadPid = async () => {
  const child = spawn(process.execPath, ["-e", ""]);
  await once(child, "exit");
  return child.pid ?? 0;
};

void test("parses the exact lab commands", () => {
  assert.deepEqual(parseLabArguments(["up"]), { command: "up", ssh: false });
  assert.deepEqual(parseLabArguments(["up", "--nodes", "2"]), {
    command: "up",
    nodes: 2,
    ssh: false,
  });
  assert.deepEqual(parseLabArguments(["status"]), { command: "status" });
  assert.deepEqual(parseLabArguments(["ssh", "check"]), {
    command: "ssh check",
  });
  assert.deepEqual(parseLabArguments(["connect"]), {
    apply: false,
    command: "connect",
  });
  assert.deepEqual(parseLabArguments(["connect", "--yes"]), {
    apply: true,
    command: "connect",
  });
  assert.deepEqual(parseLabArguments(["down", "--purge"]), {
    command: "down",
    purge: true,
  });
  assert.deepEqual(parseLabArguments(["scenario", "smoke", "--live"]), {
    command: "scenario",
  });
});

void test("parses maia <n> with the CLI's arguments as they are, with or without --", () => {
  assert.deepEqual(
    parseLabArguments(["maia", "1", "--", "project", "list", "--json"]),
    { arguments_: ["project", "list", "--json"], command: "maia", node: "1" },
  );
  assert.deepEqual(parseLabArguments(["maia", "4", "status"]), {
    arguments_: ["status"],
    command: "maia",
    node: "4",
  });
  [["maia"], ["maia", "5", "status"], ["maia", "--", "status"]].forEach(
    (arguments_) => {
      assert.throws(() => parseLabArguments(arguments_), /Usage/u);
    },
  );
});

void test("parses up with the loopback sshd", () => {
  assert.deepEqual(parseLabArguments(["up", "--ssh"]), {
    command: "up",
    ssh: true,
  });
  assert.deepEqual(parseLabArguments(["up", "--nodes", "2", "--ssh"]), {
    command: "up",
    nodes: 2,
    ssh: true,
  });
});

void test("rejects every other argument shape", () => {
  [
    [],
    ["unknown"],
    ["up", "--nodes"],
    ["up", "--nodes", "0"],
    ["up", "--nodes", "5"],
    ["up", "--nodes", "two"],
    ["up", "--purge"],
    ["up", "--ssh", "--nodes", "2"],
    ["up", "--ssh", "--ssh"],
    ["down", "--ssh"],
    ["status", "--yes"],
    ["status", "--json"],
    ["down", "--force"],
    ["connect", "--yes", "--live"],
    ["scenario", "stress", "--live"],
    ["scenario", "smoke", "--live", "--extra"],
  ].forEach((arguments_) => {
    assert.throws(() => parseLabArguments(arguments_), Error);
  });
});

void test("parses the stress scenario with its flags", () => {
  assert.deepEqual(parseLabArguments(["scenario", "stress"]), {
    command: "stress",
    options: { concurrency: 2, inject: {}, turns: 6 },
  });
  assert.deepEqual(
    parseLabArguments([
      "scenario",
      "stress",
      "--turns",
      "3",
      "--inject",
      "timeout=1",
    ]),
    {
      command: "stress",
      options: {
        concurrency: 2,
        inject: { timeout: 1 },
        turns: 3,
      },
    },
  );
  assert.throws(
    () => parseLabArguments(["scenario", "stress", "--turns", "99"]),
    Error,
  );
});

void test("parses the soak scenario with its flags", () => {
  const parsed = parseLabArguments([
    "scenario",
    "soak",
    "--minutes",
    "10",
    "--faults",
    "restart@4:2",
  ]);
  assert.equal(parsed.command, "soak");
  assert.deepEqual("options" in parsed ? parsed.options : undefined, {
    faults: [{ kind: "restart", minute: 4, node: "2" }],
    minutes: 10,
    pace: 20,
    projects: [],
    seed: 1,
  });
});

void test("scenario refuses to run without --live", () => {
  assert.throws(() => parseLabArguments(["scenario"]), Error);
  assert.throws(() => parseLabArguments(["scenario", "smoke"]), /pass --live/u);
});

/** @type {ReadonlyArray<readonly [string, string]>} */
const allowedEntries = [
  ["LANG", "en_US.UTF-8"],
  ["LC_ALL", "C"],
  ["LOGNAME", "someone"],
  ["PATH", "/usr/bin"],
  ["TERM", "xterm"],
  ["TMPDIR", "/tmp"],
  ["USER", "someone"],
];

/** A parent environment full of variables a lab child must not inherit. */
const hostileEnvironment = Object.fromEntries([
  ...[
    "ANTHROPIC_API_KEY",
    "CODEX_HOME",
    "HOME",
    "MAIA_HOME",
    "MAIA_LAB_GATEWAY_KEY_COMMAND",
    "MAIA_NODE",
    "MAIA_NODE_TEST_GIT_DRIVER",
    "MAIA_SESSION_CREDENTIAL",
    "OPENAI_API_KEY",
    "XDG_CONFIG_HOME",
  ].map((name) => /** @type {const} */ ([name, `hostile-${name}`])),
  ...allowedEntries,
]);

void test("a child inherits only the allow-listed variables", () => {
  assert.deepEqual(
    inheritedEnvironment(hostileEnvironment),
    Object.fromEntries(allowedEntries),
  );
});

void test("a lab Node gets its own HOME and MAIA_HOME, the TMPDIR recorded at startup and, on Linux, a state home in the recorded XDG_RUNTIME_DIR, never under TMPDIR", () => {
  const lab = oneLab("/checkout", "/lab/tmp", "/run/user/4242");
  const node = firstNode(lab);
  const { PATH: _inheritedPath, ...inherited } =
    inheritedEnvironment(hostileEnvironment);
  const { PATH: _labPath, ...environment } = labEnvironment(
    node,
    lab,
    hostileEnvironment,
  );
  assert.deepEqual(environment, {
    ...inherited,
    ["HOME"]: node.home,
    ["MAIA_HOME"]: node.maiaHome,
    ["TMPDIR"]: "/lab/tmp",
    ["XDG_RUNTIME_DIR"]: "/run/user/4242",
    ["XDG_STATE_HOME"]: stateHomeOf(node, lab),
  });
  assert.match(
    environment.XDG_STATE_HOME ?? "",
    /^\/run\/user\/4242\/ml-[\da-f]{6}$/u,
  );
  // macOS records no runtime directory and keeps a Node's state under HOME.
  const macos = oneLab("/checkout");
  assert.equal(
    labEnvironment(firstNode(macos), macos).XDG_STATE_HOME,
    undefined,
  );
});

void test("a lab Node's PATH starts with the lab's folders, then the inherited one", () => {
  const lab = oneLab("/checkout");
  const node = firstNode(lab);
  const folders = [
    "/checkout/.cache/dev/lab/bin",
    "/checkout/.cache/dev/lab/ssh/bin",
  ];
  assert.equal(
    labEnvironment(node, lab, hostileEnvironment).PATH,
    [...folders, inheritedEnvironment(hostileEnvironment).PATH].join(delimiter),
  );
  assert.equal(labEnvironment(node, lab, {}).PATH, folders.join(delimiter));
});

/**
 * A lab whose caller has its own `maia` and `ssh` on PATH, with the lab's
 * `maia` (over a stand-in CLI that prints its arguments) and `ssh` written.
 * @param {import("node:test").TestContext} t
 */
const shadowedTools = (t) => {
  const root = sandboxRoot(t);
  const lab = oneLab(root, join(root, "tmp"));
  const installed = join(root, "installed");
  mkdirSync(installed);
  ["maia", "ssh"].forEach((name) => {
    writeExecutable(join(installed, name), "#!/bin/sh\n");
  });
  setEnvironment(t, "PATH", [installed, "/usr/bin", "/bin"].join(delimiter));
  const cli = join(root, "apps", "cli", "dist", "development", "cli.js");
  mkdirSync(dirname(cli), { recursive: true });
  writeFileSync(cli, "console.log(JSON.stringify(process.argv.slice(2)));");
  const maia = writeLabMaia(root);
  const ssh = join(labSshPaths(root).bin, "ssh");
  makeDirectory(root, dirname(ssh));
  writeExecutable(ssh, "#!/bin/sh\n");
  return { environment: labEnvironment(firstNode(lab), lab), maia, ssh };
};

void test("every lab process finds this checkout's maia, then the lab's ssh, ahead of any on your PATH", (t) => {
  const { environment, maia, ssh } = shadowedTools(t);
  /** @param {string} name */
  const found = (name) =>
    spawnSync("/bin/sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
      env: environment,
    }).stdout.trim();
  assert.equal(found("maia"), maia);
  assert.equal(found("ssh"), ssh);
  assert.equal(statSync(maia).mode & 0o777, 0o700);
  const run = spawnSync(maia, ["mcp", "--worker"], {
    cwd: "/",
    encoding: "utf8",
    env: environment,
  });
  assert.deepEqual(JSON.parse(run.stdout), ["mcp", "--worker"]);
});

void test("port shares are disjoint and inside the worktree block", () => {
  [0, 15, 99].forEach((slot) => {
    const [first = 0, last = 0] = portBlock(slot)
      .nodeLeaseRange.split("-")
      .map(Number);
    [1, 2, 3, 4].forEach((count) => {
      const shares = portShares(slot, count).map((share) =>
        share.split("-").map(Number),
      );
      assert.equal(shares.length, count);
      shares.forEach(([low = 0, high = 0], index) => {
        assert.ok(low >= first && high <= last && low <= high);
        const [, previousHigh = -1] = shares[index - 1] ?? [];
        assert.ok(low > previousHigh, `share ${String(index)} overlaps`);
      });
    });
  });
});

/** The profiles of a four-Node lab planned in `root`. @param {string} root */
const plannedProfiles = (root) =>
  planLab({ count: 4, root, tmpdir: "/tmp" }).nodes.map(
    ({ profile }) => profile,
  );

void test("plans each Node's profile from its index and the lab root's digest, the same at every plan", () => {
  const [first = "", ...others] = plannedProfiles("/checkout");
  const digest = first.slice("dev-lab-1-".length);
  assert.match(first, /^dev-lab-1-[0-9a-f]{12}$/u);
  assert.deepEqual(
    others,
    ["2", "3", "4"].map((name) => `dev-lab-${name}-${digest}`),
  );
  assert.deepEqual(plannedProfiles("/checkout"), [first, ...others]);
  assert.ok(!plannedProfiles("/other-checkout").includes(first));
});

void test("the lab record round-trips at mode 0600 with the TMPDIR it was started under", (t) => {
  const root = sandboxRoot(t);
  const lab = planLab({ count: 2, root, tmpdir: "/lab/tmp" });
  writeLab(root, lab);
  assert.deepEqual(readLab(root), lab);
  assert.equal(statSync(join(labRoot(root), "lab.json")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(labRoot(root)), ["lab.json"]);
});

void test("the record is published by rename and never written through a planted link", (t) => {
  const root = sandboxRoot(t);
  const outside = join(sandboxRoot(t), "target");
  mkdirSync(labRoot(root), { recursive: true });
  symlinkSync(
    outside,
    join(labRoot(root), `lab.json.${String(process.pid)}.tmp`),
  );
  assert.throws(() => {
    writeLab(root, oneLab(root));
  }, /EEXIST/u);
  assert.equal(existsSync(outside), false);
});

/** A one-Node lab planned with the XDG runtime directory given. @param {string} root @param {string} runtimeDirectory */
const runtimeLab = (root, runtimeDirectory) =>
  planLab({ count: 1, root, runtimeDirectory, tmpdir: "/tmp" });

void test(
  "on Linux the lab gives every process the XDG_RUNTIME_DIR up saw, so a Node's runtime folder leaves the shared /tmp",
  { skip: process.platform !== "linux" },
  () => {
    const lab = runtimeLab("/checkout", "/run/user/4242");
    const node = firstNode(lab);
    assert.equal(labEnvironment(node, lab).XDG_RUNTIME_DIR, "/run/user/4242");
    assert.match(
      labDirectories(node, lab).runtime,
      /^\/run\/user\/4242\/maia\/[\da-f]{16}$/u,
    );
    const relative = runtimeLab("/checkout", "run/user/4242");
    assert.equal(
      labEnvironment(firstNode(relative), relative).XDG_RUNTIME_DIR,
      undefined,
    );
    const older = planLab({ count: 1, root: "/checkout", tmpdir: "/tmp" });
    assert.match(
      labDirectories(firstNode(older), older).runtime,
      /^\/tmp\/maia-\d+\/[\da-f]{16}$/u,
    );
  },
);

/** Your /run/user/<uid>, the one runtime folder a lab accepts. */
const userRuntime = `/run/user/${String(process.getuid?.())}`;

void test("the lab record keeps the XDG runtime directory, reads an older record without it and refuses a relative one", (t) => {
  const root = sandboxRoot(t);
  writeLab(root, oneLab(root));
  assert.equal(readLab(root)?.runtimeDirectory, undefined);
  const lab = runtimeLab(root, userRuntime);
  writeLab(root, lab);
  assert.equal(readLab(root)?.runtimeDirectory, userRuntime);
  writeFileSync(
    join(labRoot(root), "lab.json"),
    JSON.stringify({
      nodes: [{ profile: firstNode(lab).profile }],
      runtimeDirectory: "relative",
      tmpdir: "/tmp",
    }),
  );
  assert.throws(() => readLab(root), /lab record .* is invalid/u);
});

void test("a lab record whose runtime folder is not exactly your /run/user/<uid> is refused when read, and the refusal names that folder", (t) => {
  const root = sandboxRoot(t);
  const other = `/run/user/${String((process.getuid?.() ?? 0) + 1)}`;
  ["/tmp/evil/r", `${userRuntime}/`, other].forEach((runtimeDirectory) => {
    writeLab(root, runtimeLab(root, runtimeDirectory));
    assert.throws(
      () => readLab(root),
      new RegExp(
        `names ${runtimeDirectory} as its XDG_RUNTIME_DIR, but a lab keeps its Nodes' state in ${userRuntime} alone`,
        "u",
      ),
    );
  });
});

/** An lstat stand-in: a folder of an owner with the permission bits of `mode`, or a link. @typedef {Readonly<{ link?: boolean; mode: number; uid: number }>} FakeEntry */

/**
 * Stands lstat in for the given paths, so a test can shape /run and
 * /run/user. Change `fakes` to change them.
 * @param {import("node:test").TestContext} t
 * @param {Record<string, FakeEntry>} fakes
 */
const fakeLstat = (t, fakes) => {
  const original = fs.lstatSync;
  mock.method(
    fs,
    "lstatSync",
    (
      /** @type {string} */ path,
      /** @type {import("node:fs").StatSyncOptions} */ options,
    ) => {
      const fake = fakes[path];
      return fake === undefined
        ? original(path, options)
        : {
            isDirectory: () => fake.link !== true,
            isSymbolicLink: () => fake.link === true,
            mode: fake.mode,
            uid: fake.uid,
          };
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
};

/** A folder of yours at 0700, as lstat reports it. @type {FakeEntry} */
const ownFolder = { mode: 0o700, uid: process.geteuid?.() ?? 0 };

/** The way to your /run/user/<uid> as systemd-logind makes it, and a folder of yours at 0700 elsewhere. @returns {Record<string, FakeEntry>} */
const loginFakes = () => ({
  ["/run"]: { mode: 0o755, uid: 0 },
  ["/run/user"]: { mode: 0o755, uid: 0 },
  ["/tmp/evil/r"]: ownFolder,
  [`${userRuntime}/`]: ownFolder,
  [userRuntime]: ownFolder,
});

/** Checks the runtime folder of a one-Node lab that recorded `runtimeDirectory`. @param {string} runtimeDirectory */
const checkRuntime = (runtimeDirectory) => {
  assertRuntimeDirectory(
    { ...oneLab("/checkout"), runtimeDirectory },
    "started",
  );
};

const runtimeRefusal = new RegExp(
  `state home in ${userRuntime}, the XDG_RUNTIME_DIR systemd-logind makes for you: .* This lab has `,
  "u",
);

void test("a Linux lab accepts your /run/user/<uid>, and no other runtime folder, even one of yours at 0700", (t) => {
  fakeLstat(t, loginFakes());
  assert.doesNotThrow(() => {
    checkRuntime(userRuntime);
  });
  // A folder of yours under another user's folder, which that user can rename
  // and replace with a link; and a trailing slash, which lstat follows through
  // a link.
  ["/tmp/evil/r", `${userRuntime}/`].forEach((runtimeDirectory) => {
    assert.throws(() => {
      checkRuntime(runtimeDirectory);
    }, runtimeRefusal);
  });
});

void test("a Linux lab refuses your /run/user/<uid> unless /run and /run/user are root's and writable by nobody else, and none of the three is a link", (t) => {
  const fakes = loginFakes();
  fakeLstat(t, fakes);
  const { uid } = ownFolder;
  /** @type {ReadonlyArray<readonly [string, FakeEntry]>} */
  const faults = [
    ["/run/user", { mode: 0o755, uid: uid + 1 }],
    ["/run/user", { link: true, mode: 0o777, uid: 0 }],
    ["/run", { mode: 0o775, uid: 0 }],
    [userRuntime, { link: true, mode: 0o777, uid }],
    [userRuntime, { mode: 0o750, uid }],
  ];
  faults.forEach(([path, fault]) => {
    Object.assign(fakes, loginFakes(), { [path]: fault });
    assert.throws(() => {
      checkRuntime(userRuntime);
    }, runtimeRefusal);
  });
});

void test("the lab record rejects a tampered Node or temporary directory", (t) => {
  const root = sandboxRoot(t);
  const lab = oneLab(root);
  writeLab(root, lab);
  const record = join(labRoot(root), "lab.json");
  const node = { profile: firstNode(lab).profile };
  [
    { nodes: [{ profile: node.profile.toUpperCase() }], tmpdir: "/lab/tmp" },
    { nodes: [{ profile: "dev-lab-1-abcdef" }], tmpdir: "/lab/tmp" },
    {
      nodes: [{ profile: node.profile.replace("-1-", "-2-") }],
      tmpdir: "/lab/tmp",
    },
    { nodes: [{ profile: "dev-other-abcdef" }], tmpdir: "/lab/tmp" },
    { nodes: [{ profile: "default" }], tmpdir: "/lab/tmp" },
    { nodes: [node], tmpdir: "relative/tmp" },
    { nodes: [node] },
    { nodes: [], tmpdir: "/lab/tmp" },
    { nodes: Array.from({ length: 5 }, () => node), tmpdir: "/lab/tmp" },
  ].forEach((change) => {
    writeFileSync(record, JSON.stringify(change));
    assert.throws(() => readLab(root), /invalid/u, JSON.stringify(change));
  });
});

void test("lab paths stay inside the lab root", (t) => {
  const root = sandboxRoot(t);
  Object.values(labNodePaths(root, "1")).forEach((path) => {
    assert.doesNotThrow(() => {
      assertNoSymlinks(root, path);
    });
    assert.ok(path.startsWith(labRoot(root)), path);
  });
});

void test("a link anywhere between the checkout and a lab path is refused", (t) => {
  const outside = sandboxRoot(t);
  const links = [
    [".cache"],
    [".cache", "dev"],
    [".cache", "dev", "lab"],
    [".cache", "dev", "lab", "1"],
  ];
  links.forEach((parts) => {
    const root = sandboxRoot(t);
    const link = join(root, ...parts);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(outside, link);
    assert.throws(
      () => {
        makeDirectory(root, labNodePaths(root, "1").home);
      },
      /symbolic link/u,
      parts.join("/"),
    );
  });
  assert.deepEqual(readdirSync(outside), []);
});

void test("a path outside the checkout is refused", (t) => {
  const root = sandboxRoot(t);
  assert.throws(() => {
    assertNoSymlinks(root, join(root, "..", "elsewhere"));
  }, /outside the checkout/u);
});

void test("a dangling link at the record path is refused when read, and replaced without writing through it", (t) => {
  const root = sandboxRoot(t);
  mkdirSync(labRoot(root), { recursive: true });
  const target = join(root, "elsewhere");
  const record = join(labRoot(root), "lab.json");
  symlinkSync(target, record);
  assert.throws(() => readLab(root), /symbolic link/u);
  writeLab(root, oneLab(root));
  assert.equal(existsSync(target), false);
  assert.equal(lstatSync(record).isSymbolicLink(), false);
});

/** A Node whose folders exist under a sandbox checkout. @param {import("node:test").TestContext} t */
const preparedNode = (t) => {
  const root = sandboxRoot(t);
  const lab = sandboxLab(t, root);
  const node = firstNode(lab);
  prepareNode({ lab, node, root });
  return { lab, node, root };
};

void test("a Node launched without --ssh finds the lab's ssh, which refuses rather than run the system ssh with your ~/.ssh", (t) => {
  setEnvironment(t, "PATH", ["/usr/bin", "/bin"].join(delimiter));
  const { lab, node, root } = preparedNode(t);
  const environment = labEnvironment(node, lab);
  const { bin, clientConfig } = labSshPaths(root);
  /** @param {ReadonlyArray<string>} command */
  const run = ([file = "", ...arguments_]) =>
    spawnSync(file, arguments_, { encoding: "utf8", env: environment });
  const ssh = run(["/bin/sh", "-c", "command -v ssh"]).stdout.trim();
  assert.equal(ssh, join(bin, "ssh"));
  const refused = run([ssh, "-V"]);
  assert.equal(refused.status, 255);
  assert.match(refused.stderr, /ssh configuration is missing/u);
  assert.doesNotMatch(refused.stderr, /OpenSSH/u);
  if (!existsSync("/usr/bin/ssh")) return;
  writeLeaf(clientConfig, "", false);
  assert.match(run([ssh, "-V"]).stderr, /OpenSSH/u);
});

void test("a link planted at the lab's ssh configuration or wrapper is refused, by up and by the wrapper", (t) => {
  setEnvironment(t, "PATH", ["/usr/bin", "/bin"].join(delimiter));
  const { lab, node, root } = preparedNode(t);
  const { bin, clientConfig } = labSshPaths(root);
  const ssh = join(bin, "ssh");
  const outside = join(dirname(root), "config");
  writeFileSync(outside, "Host *\n");
  symlinkSync(outside, clientConfig);
  const run = spawnSync(ssh, ["-V"], {
    encoding: "utf8",
    env: labEnvironment(node, lab),
  });
  assert.equal(run.status, 255);
  assert.doesNotMatch(run.stderr, /OpenSSH/u);
  assert.throws(() => {
    prepareNode({ lab, node, root });
  }, /not a regular file/u);
  rmSync(clientConfig);
  rmSync(ssh);
  symlinkSync(openSsh.ssh, ssh);
  assert.throws(() => {
    prepareNode({ lab, node, root });
  }, /not a regular file/u);
  assert.equal(readFileSync(outside, "utf8"), "Host *\n");
});

void test("prepares the Node's folders at mode 0700", (t) => {
  const { lab, node } = preparedNode(t);
  [
    dirname(node.home),
    node.home,
    node.maiaHome,
    stateHomeOf(node, lab),
  ].forEach((path) => {
    assert.equal(statSync(path).mode & 0o777, 0o700, path);
  });
});

void test("a link anywhere under HOME or MAIA_HOME is refused at every launch", (t) => {
  const { lab, node, root } = preparedNode(t);
  const outside = sandboxRoot(t);
  [node.home, node.maiaHome].forEach((directory) => {
    [
      ".vendor",
      join(".codex", "config.toml"),
      join("a", "b", "c", "d"),
    ].forEach((name) => {
      const link = join(directory, name);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(outside, link);
      assert.throws(() => {
        prepareNode({ lab, node, root });
      }, /symbolic link sits under/u);
      rmSync(join(directory, name.split(sep)[0] ?? name), {
        force: true,
        recursive: true,
      });
    });
  });
  assert.doesNotThrow(() => {
    prepareNode({ lab, node, root });
  });
});

void test("the scan for links does not follow a link that points back at HOME", (t) => {
  const { lab, node, root } = preparedNode(t);
  symlinkSync(node.home, join(node.home, "loop"));
  assert.throws(() => {
    prepareNode({ lab, node, root });
  }, /symbolic link sits under/u);
});

void test("a link on the way to the Node's state folder is refused", (t) => {
  const { lab, node } = preparedNode(t);
  const outside = sandboxRoot(t);
  const { state } = labDirectories(node, lab);
  mkdirSync(dirname(dirname(state)), { recursive: true });
  symlinkSync(outside, dirname(state));
  assert.throws(() => {
    assertNodeDirectories(node, lab);
  }, /symbolic link/u);
});

void test("a Node that is running is not scanned, because the scan guards a launch", (t) => {
  const { lab, node, root } = preparedNode(t);
  const { runtime } = labDirectories(node, lab);
  mkdirSync(runtime, { recursive: true });
  symlinkSync(sandboxRoot(t), join(node.home, ".vendor"));
  assert.throws(() => {
    prepareNode({ lab, node, root });
  }, /symbolic link sits under/u);
  writeFileSync(
    join(runtime, "connection.json"),
    JSON.stringify({ pid: process.pid }),
  );
  assert.doesNotThrow(() => {
    prepareNode({ lab, node, root });
  });
});

/**
 * A stand-in for the Codex executable: a file, and a link to it from a folder
 * that can sit on the search path.
 * @param {import("node:test").TestContext} t
 */
const codexStandIn = (t) => {
  const directory = sandboxRoot(t);
  const real = join(directory, "vendor", "codex");
  const bin = join(directory, "bin");
  mkdirSync(dirname(real));
  mkdirSync(bin);
  writeFileSync(real, "#!/bin/sh\n", { mode: 0o755 });
  symlinkSync(real, join(bin, "codex"));
  return { bin, directory, real };
};

/**
 * A Codex Session home of the Node, and the folder where Codex 0.163.0 puts
 * its helper links on macOS (`tmp/arg0-macos/codex-arg0<random>/`).
 * @param {import("./nodes/record.mjs").LabNode} node @param {import("./nodes/record.mjs").Lab} lab
 */
const codexFolders = (node, lab) => {
  const { state } = labDirectories(node, lab);
  const home = join(state, "harness", "codex", "session_x", "home");
  const folder = join(home, "tmp", "arg0-macos", "codex-arg08k1z9P");
  return { folder, home, state };
};

/** Gives the test the PATH of the process, restored afterwards. @param {import("node:test").TestContext} t */
const searchPathSetter = (t) => {
  setEnvironment(t, "PATH", process.env.PATH ?? "");
  return (/** @type {string} */ value) => {
    process.env.PATH = value;
  };
};

void test("the helper links Codex makes for its Session do not break a repeated launch", (t) => {
  const { lab, node, root } = preparedNode(t);
  const { bin, real } = codexStandIn(t);
  setEnvironment(t, "PATH", bin);
  const { folder } = codexFolders(node, lab);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, ".lock"), "");
  symlinkSync(join(bin, "codex"), join(folder, "apply_patch"));
  symlinkSync(real, join(folder, "applypatch"));
  assert.doesNotThrow(() => {
    prepareNode({ lab, node, root });
  });
});

/** Plants a link, runs the check, removes the link. @param {string} link @param {string} target @param {() => void} check */
const trying = (link, target, check) => {
  mkdirSync(dirname(link), { recursive: true });
  symlinkSync(target, link);
  check();
  rmSync(link);
};

/**
 * A prepared Node, a stand-in Codex on its PATH, and Codex's folders in it.
 * `allowed` and `refused` try a link against the preparation for a launch.
 * @param {import("node:test").TestContext} t
 */
const helperLinkLab = (t) => {
  const { lab, node, root } = preparedNode(t);
  const stand = codexStandIn(t);
  const setSearchPath = searchPathSetter(t);
  setSearchPath(stand.bin);
  const prepare = () => {
    prepareNode({ lab, node, root });
  };
  return {
    ...stand,
    ...codexFolders(node, lab),
    allowed: (/** @type {string} */ link, /** @type {string} */ target) => {
      trying(link, target, () => {
        assert.doesNotThrow(prepare);
      });
    },
    node,
    refused: (/** @type {string} */ link, /** @type {string} */ target) => {
      trying(link, target, () => {
        assert.throws(prepare, /symbolic link sits under/u);
      });
    },
    setSearchPath,
  };
};

void test("only a link to the Codex executable itself is allowed", (t) => {
  const { allowed, directory, folder, real, refused } = helperLinkLab(t);
  const place = join(folder, "apply_patch");
  const other = join(directory, "other");
  writeFileSync(other, "not codex");
  mkdirSync(join(directory, "plain"));
  allowed(place, real);
  allowed(join(folder, "applypatch"), join(directory, "bin", "codex"));
  refused(place, other);
  refused(place, join(directory, "plain"));
  refused(place, join(directory, "missing"));
});

void test("only Codex's own place and names are allowed: not a lookalike path, not another name", (t) => {
  const { folder, home, node, real, refused, state } = helperLinkLab(t);
  const tail = relative(state, join(folder, "apply_patch"));
  const lookalike = join("unrelated", "harness", "codex", "fake", "home");
  refused(join(folder, "config.json"), real);
  refused(join(folder, "apply_patch.bak"), real);
  refused(join(dirname(folder), "other-arg08k1z9P", "apply_patch"), real);
  refused(join(home, "tmp", "arg0", "codex-arg0abc", "apply_patch"), real);
  refused(join(node.maiaHome, "unrelated", tail), real);
  refused(join(node.home, "unrelated", tail), real);
  refused(
    join(node.maiaHome, lookalike, "tmp", "arg0", "x", "config.json"),
    real,
  );
  refused(join(folder, "deeper", "apply_patch"), real);
  refused(join(home, "tmp", "apply_patch"), real);
  refused(join(home, "config.toml"), real);
  refused(
    join(
      dirname(dirname(home)),
      "a",
      "b",
      "home",
      relative(home, folder),
      "apply_patch",
    ),
    real,
  );
  refused(join(node.home, ".vendor"), real);
});

/** Folders that each hold a different kind of `codex` entry. @param {string} directory */
const candidateFolders = (directory) => {
  const absent = join(directory, "absent");
  const aDirectory = join(directory, "directory");
  const plain = join(directory, "plain");
  const dangling = join(directory, "dangling");
  [absent, join(aDirectory, "codex"), plain, dangling].forEach((path) => {
    mkdirSync(path, { recursive: true });
  });
  writeFileSync(join(plain, "codex"), "not executable", { mode: 0o644 });
  symlinkSync(join(directory, "missing"), join(dangling, "codex"));
  return { absent, aDirectory, dangling, plain };
};

void test("a helper link is allowed only for the Codex executable the Node resolves: the first candidate decides", (t) => {
  const { allowed, bin, directory, folder, real, refused, setSearchPath } =
    helperLinkLab(t);
  const { absent, aDirectory, dangling, plain } = candidateFolders(directory);
  const link = join(folder, "apply_patch");
  /** @param {string} first */
  const before = (first) => `${first}${delimiter}${bin}`;
  setSearchPath(before(absent));
  allowed(link, real);
  setSearchPath(before(join(plain, "codex")));
  allowed(link, real);
  [
    ["", real],
    ["", join(directory, "missing")],
    [join(directory, "nowhere"), real],
    [before("relative"), real],
    [before(aDirectory), real],
    [before(plain), real],
    [before(dangling), real],
    [before(plain), join(plain, "codex")],
    [before(aDirectory), join(aDirectory, "codex")],
  ].forEach(([searchPath = "", target = ""]) => {
    setSearchPath(searchPath);
    refused(link, target);
  });
});

void test("a search path the Node rejects for its size leads to no Codex executable", (t) => {
  const { allowed, bin, directory, folder, real, refused, setSearchPath } =
    helperLinkLab(t);
  const link = join(folder, "apply_patch");
  const labFolders = labBins("/checkout").length;
  /** @param {number} count */
  const entries = (count) =>
    [bin, ...Array.from({ length: count - 1 }, () => directory)].join(
      delimiter,
    );
  setSearchPath(entries(64 - labFolders));
  allowed(link, real);
  setSearchPath(entries(65 - labFolders));
  refused(link, real);
  setSearchPath(`${bin}${delimiter}/${"a".repeat(16 * 1024)}`);
  refused(link, real);
});

void test(
  "a folder the Node cannot search blocks the Codex executable, as it blocks the Node",
  { skip: process.getuid?.() === 0 },
  (t) => {
    const { bin, directory, folder, real, refused, setSearchPath } =
      helperLinkLab(t);
    const locked = join(directory, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    setSearchPath(`${locked}${delimiter}${bin}`);
    try {
      refused(join(folder, "apply_patch"), real);
    } finally {
      chmodSync(locked, 0o700);
    }
  },
);

/**
 * An npm install of Codex, as on Linux: `codex` on the search path leads to
 * the launcher `bin/codex.js`, which runs the native binary from its platform
 * package or its own `vendor` folder.
 * @param {import("node:test").TestContext} t
 */
const npmCodex = (t) => {
  const directory = sandboxRoot(t);
  const root = join(directory, "lib", "node_modules", "@openai", "codex");
  const triple = "x86_64-unknown-linux-musl";
  const launcher = join(root, "bin", "codex.js");
  const platform = join(root, "node_modules", "@openai", "codex-linux-x64");
  const native = join(platform, "vendor", triple, "bin", "codex");
  const bundled = join(root, "vendor", triple, "bin", "codex");
  const bin = join(directory, "bin");
  [launcher, native, bundled].forEach((path) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
  });
  mkdirSync(bin);
  symlinkSync(launcher, join(bin, "codex"));
  return { bin, bundled, launcher, native, root, triple };
};

/** Where Codex 0.163.0 puts its helper links on Linux. @param {string} home */
const linuxHelperFolder = (home) =>
  join(home, "tmp", "arg0-linux", "codex-arg04RGilM");

/** A helper-link lab whose Node resolves an npm Codex. @param {import("node:test").TestContext} t */
const npmHelperLinkLab = (t) => {
  const lab = helperLinkLab(t);
  const npm = npmCodex(t);
  lab.setSearchPath(npm.bin);
  const folder = linuxHelperFolder(lab.home);
  return { lab, link: join(folder, "apply_patch"), linux: folder, npm };
};

void test("Codex's Linux helper links may point at the native binary of the npm Codex the Node resolves", (t) => {
  const { lab, link, linux, npm } = npmHelperLinkLab(t);
  ["apply_patch", "applypatch", "codex-linux-sandbox"].forEach((name) => {
    lab.allowed(join(linux, name), npm.native);
  });
  lab.allowed(link, npm.bundled);
  lab.allowed(link, npm.launcher);
});

void test("Codex's Linux helper links may point at nothing else, and only in their own folder", (t) => {
  const { lab, link, linux, npm } = npmHelperLinkLab(t);
  const stray = join(npm.root, "vendor", npm.triple, "codex");
  writeFileSync(stray, "#!/bin/sh\n", { mode: 0o755 });
  [
    [link, npmCodex(t).native],
    [link, lab.real],
    [link, stray],
    [join(linux, "codex-linux-sandbox.bak"), npm.native],
    [join(linux, "config.json"), npm.native],
    [join(dirname(linux), "other-arg04RGilM", "apply_patch"), npm.native],
    [join(lab.folder, "codex-linux-sandbox"), npm.native],
  ].forEach(([path = "", target = ""]) => {
    lab.refused(path, target);
  });
});

void test("a codex.js outside the @openai/codex package vouches for no binary", (t) => {
  const { allowed, directory, home, refused, setSearchPath } = helperLinkLab(t);
  const tool = join(directory, "tool");
  const launcher = join(tool, "bin", "codex.js");
  const native = join(
    tool,
    "vendor",
    "x86_64-unknown-linux-musl",
    "bin",
    "codex",
  );
  const bin = join(directory, "other-bin");
  [launcher, native].forEach((path) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
  });
  mkdirSync(bin);
  symlinkSync(launcher, join(bin, "codex"));
  setSearchPath(bin);
  const folder = linuxHelperFolder(home);
  allowed(join(folder, "apply_patch"), launcher);
  refused(join(folder, "apply_patch"), native);
});

void test("a native Codex on the search path allows no other binary beside it", (t) => {
  const { allowed, bin, home, real, refused } = helperLinkLab(t);
  const folder = linuxHelperFolder(home);
  const beside = join(
    dirname(real),
    "x86_64-unknown-linux-musl",
    "bin",
    "codex",
  );
  mkdirSync(dirname(beside), { recursive: true });
  writeFileSync(beside, "#!/bin/sh\n", { mode: 0o755 });
  assert.equal(process.env.PATH, bin);
  allowed(join(folder, "codex-linux-sandbox"), real);
  refused(join(folder, "apply_patch"), beside);
});

void test("a HOME that is a link is refused", (t) => {
  const { lab, node, root } = preparedNode(t);
  const outside = sandboxRoot(t);
  rmSync(node.home, { recursive: true });
  symlinkSync(outside, node.home);
  assert.throws(() => {
    prepareNode({ lab, node, root });
  }, /symbolic link/u);
  assert.deepEqual(readdirSync(outside), []);
});

void test("a link above the lab root stops the launch before anything is created", (t) => {
  const root = sandboxRoot(t);
  const outside = sandboxRoot(t);
  const lab = oneLab(root, join(root, "tmp"));
  mkdirSync(join(root, ".cache"));
  symlinkSync(outside, join(root, ".cache", "dev"));
  assert.throws(() => {
    prepareNode({ lab, node: firstNode(lab), root });
  }, /symbolic link/u);
  assert.deepEqual(readdirSync(outside), []);
});

void test("a lab folder your group or others can write gets no script, whatever made it", (t) => {
  const root = sandboxRoot(t);
  const [bin = ""] = labBins(root);
  mkdirSync(bin, { mode: 0o700, recursive: true });
  /** @type {ReadonlyArray<readonly [folder: string, mode: number]>} */
  const cases = [
    [bin, 0o770],
    [bin, 0o707],
    [labRoot(root), 0o777],
  ];
  cases.forEach(([folder, mode]) => {
    chmodSync(folder, mode);
    assert.throws(() => writeLabMaia(root), /must be yours/u);
    assert.equal(existsSync(join(bin, "maia")), false);
    chmodSync(folder, 0o700);
  });
  writeLabMaia(root);
  assert.equal(statSync(join(bin, "maia")).mode & 0o777, 0o700);
});

void test("the lab refuses a checkout in a folder anyone can write, a sticky one too", (t) => {
  const shared = join(dirname(sandboxRoot(t)), "shared");
  const root = join(shared, "checkout");
  mkdirSync(root, { recursive: true });
  [0o777, 0o1777].forEach((mode) => {
    chmodSync(shared, mode);
    assert.throws(() => {
      makeDirectory(root, labRoot(root));
    }, /another user can change it/u);
  });
  chmodSync(shared, 0o755);
  makeDirectory(root, labRoot(root));
  assert.equal(statSync(labRoot(root)).mode & 0o777, 0o700);
});

void test(
  "the sshd log refuses a planted link before sshd starts, so a file outside the lab stays as it was",
  { skip: !Object.values(openSsh).every((path) => existsSync(path)) },
  (t) => {
    const root = sandboxRoot(t);
    const lab = oneLab(root, join(root, "tmp"));
    const outside = join(dirname(root), "known_hosts");
    writeFileSync(outside, "sentinel\n");
    const { log } = labSshPaths(root);
    makeDirectory(root, dirname(log));
    symlinkSync(outside, log);
    assert.throws(() => prepareSsh({ lab, port: 1, root }), /ELOOP/u);
    assert.equal(readFileSync(outside, "utf8"), "sentinel\n");
    rmSync(log);
    prepareSsh({ lab, port: 1, root });
    assert.equal(lstatSync(log).isFile(), true);
    assert.equal(statSync(log).mode & 0o777, 0o600);
  },
);

void test("a checkout under a folder a shared group can write is refused; your private group alone may write it", (t) => {
  const shared = join(dirname(sandboxRoot(t)), "shared");
  const root = join(shared, "checkout");
  mkdirSync(root, { recursive: true });
  const uid = process.geteuid?.() ?? -1;
  const gid = process.getegid?.() ?? -1;
  chownSync(shared, -1, gid);
  chmodSync(shared, 0o770);
  assert.throws(() => {
    makeDirectory(root, labRoot(root), { uid });
  }, /another user can change it/u);
  makeDirectory(root, labRoot(root), { privateGroupId: gid, uid });
  assert.equal(statSync(labRoot(root)).mode & 0o777, 0o700);
});

/** The Node's own cases for its user-private-group rule (services/node/src/runtime/process/resource/launch/private-group.test.ts). */
const PASSWD = "root:x:0:0::/root:/bin/sh\nu:x:1000:1000::/home/u:/bin/bash\n";
const GROUP = "root:x:0:\nsudo:x:27:u\nu:x:1000:\n";
/** @type {ReadonlyArray<readonly [name: string, group: string, passwd: string, expected: number | undefined, user?: string]>} */
const groupCases = [
  ["a group named after the user, no other member", GROUP, PASSWD, 1000],
  ["the user listed as its own member", "u:x:1000:u\n", PASSWD, 1000],
  ["another member", "u:x:1000:v\n", PASSWD, undefined],
  ["the user and another member", "u:x:1000:u,v\n", PASSWD, undefined],
  [
    "a second group with the same gid",
    "u:x:1000:\nshared:x:1000:\n",
    PASSWD,
    undefined,
  ],
  ["a primary group with another name", "staff:x:1000:\n", PASSWD, undefined],
  ["a gid the group file lacks", "root:x:0:\n", PASSWD, undefined],
  [
    "another user with the same primary group",
    GROUP,
    `${PASSWD}v:x:1001:1000::/home/v:/bin/sh\n`,
    undefined,
  ],
  ["no user name", GROUP, PASSWD, undefined, ""],
  ["a gid field with a space", "u:x: 1000:\n", PASSWD, undefined],
  ["a member list ending in a comma", "u:x:1000:u,\n", PASSWD, undefined],
  ["a CRLF line end", "u:x:1000:\r\n", PASSWD, undefined],
  ["a gid with a leading zero", "u:x:01000:\n", PASSWD, 1000],
  ["a commented duplicate", `${GROUP}#u:x:1000:\n`, PASSWD, undefined],
  [
    "a commented passwd entry with the same primary gid",
    GROUP,
    `${PASSWD}#v:x:1001:1000::/home/v:/bin/sh\n`,
    undefined,
  ],
];

void test("the lab finds the user's private group by the Node's own rule", () => {
  groupCases.forEach(([name, group, passwd, expected, user = "u"]) => {
    assert.equal(
      userPrivateGroupId({ gid: 1000, group, passwd, user }),
      expected,
      name,
    );
  });
  assert.equal(
    userPrivateGroupId({
      gid: 1000,
      group: "1000:x:1000:\n",
      passwd: "1e3:x:1000:1000::/home/u:/bin/sh\n",
      user: "1e3",
    }),
    undefined,
  );
});

void test("the lab lets nobody but you, root and your private group write a folder above it, as the Node does", () => {
  const user = { privateGroupId: 1000, uid: 1000 };
  /** @type {ReadonlyArray<readonly [accepted: boolean, gid: number, mode: number, uid: number, user?: import("./nodes/record.mjs").LabUser]>} */
  const cases = [
    [true, 1000, 0o755, 1000],
    [true, 1000, 0o775, 1000],
    [true, 1000, 0o4775, 1000],
    [true, 1000, 0o775, 0],
    [true, 27, 0o755, 0],
    [false, 27, 0o775, 1000],
    [false, 1000, 0o775, 1000, { uid: 1000 }],
    [false, 1000, 0o777, 1000],
    [false, 1000, 0o757, 1000],
    [false, 1000, 0o755, 1001],
  ];
  cases.forEach(([accepted, gid, mode, uid, who = user]) => {
    assert.equal(
      !othersCanWrite({ gid, mode, uid }, who),
      accepted,
      `uid ${String(uid)} gid ${String(gid)} mode ${mode.toString(8)}`,
    );
  });
});

/** The files in a folder that a publish left behind. @param {string} folder */
const leftovers = (folder) =>
  readdirSync(folder).filter((name) => name.endsWith(".tmp"));

void test("the lab publishes a script and its ssh configuration whole, by rename, never rewriting one in place", (t) => {
  const root = sandboxRoot(t);
  const [bin = ""] = labBins(root);
  const maia = writeLabMaia(root);
  const before = statSync(maia).ino;
  writeLabMaia(root);
  assert.notEqual(statSync(maia).ino, before);
  assert.equal(statSync(maia).mode & 0o777, 0o700);
  assert.deepEqual(leftovers(bin), []);
  if (!Object.values(openSsh).every((path) => existsSync(path))) return;
  const lab = oneLab(root, join(root, "tmp"));
  const { clientConfig, directory } = labSshPaths(root);
  prepareSsh({ lab, port: 1, root });
  const config = statSync(clientConfig).ino;
  prepareSsh({ lab, port: 1, root });
  assert.notEqual(statSync(clientConfig).ino, config);
  assert.equal(statSync(clientConfig).mode & 0o777, 0o600);
  assert.deepEqual(leftovers(directory), []);
});

void test("socket paths over the OS limit are refused", () => {
  const long = `/${"a".repeat(90)}`;
  assert.throws(() => {
    assertSocketPaths(oneLab("/checkout", long, long));
  }, /socket path/u);
  assert.doesNotThrow(() => {
    assertSocketPaths(oneLab("/checkout", "/tmp", "/run/user/1001"));
  });
});

void test(
  "a coding Claude Code Session's sandbox sockets fit beside a lab Node's runtime directory, whatever the checkout's path",
  { skip: process.platform !== "linux" },
  () => {
    // A uid of 8 digits, far more than a host has.
    const lab = oneLab(`/${"c".repeat(60)}`, "/tmp", "/run/user/12345678");
    const socket = join(
      profileTemporaryDirectory(labDirectories(firstNode(lab), lab)),
      "0".repeat(12),
      `claude-socks-${"0".repeat(16)}.sock`,
    );
    assert.ok(Buffer.byteLength(socket) <= 107, socket);
  },
);

void test("a Node's runtime directory follows the TMPDIR recorded at startup, not the caller's", (t) => {
  const { node, root, runtime } = stagedLab(t);
  writeFileSync(
    join(runtime, "connection.json"),
    JSON.stringify({ pid: process.pid }),
  );
  setEnvironment(t, "TMPDIR", sandboxRoot(t));
  assert.deepEqual(busyLabNode(root), {
    name: node.name,
    pid: process.pid,
    state: "running",
  });
});

void test("a running lab sshd keeps the lab busy; a reused or dead pid does not", async (t) => {
  const { root } = stagedLab(t);
  const { directory, pid, serverConfig } = labSshPaths(root);
  mkdirSync(directory, { recursive: true });
  const sshd = spawn(process.execPath, [
    "-e",
    "setInterval(() => {}, 1000)",
    "--",
    "-f",
    serverConfig,
    "-E",
  ]);
  await once(sshd, "spawn");
  t.after(() => sshd.kill());
  writeFileSync(pid, String(sshd.pid));
  assert.deepEqual(busyLabNode(root), {
    name: "sshd",
    pid: sshd.pid,
    state: "running",
  });
  writeFileSync(pid, String(process.pid));
  assert.equal(busyLabNode(root), undefined);
  writeFileSync(pid, String(await deadPid()));
  assert.equal(busyLabNode(root), undefined);
});

void test("a lab file gets mode 0600 whatever mode it had, and a link at the file stops the write", (t) => {
  const directory = sandboxRoot(t);
  const file = join(directory, "config");
  writeFileSync(file, "old", { mode: 0o644 });
  writeLeaf(file, "new", false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, "utf8"), "new");
  const target = join(directory, "target");
  writeFileSync(target, "kept");
  symlinkSync(target, join(directory, "link"));
  assert.throws(() => {
    writeLeaf(join(directory, "link"), "x", false);
  });
  assert.equal(readFileSync(target, "utf8"), "kept");
});
void test("the lab lock admits one holder at a time", (t) => {
  const root = sandboxRoot(t);
  const release = labLock(root);
  assert.throws(() => labLock(root), /Another lab command holds/u);
  release();
  const again = labLock(root);
  again();
  assert.equal(existsSync(join(root, ".cache", "dev", "lab.lock")), false);
});

void test("a lock is never taken over: a live holder is waited for, a dead one is a stale lock to remove by hand", async (t) => {
  const root = sandboxRoot(t);
  const directory = join(root, ".cache", "dev", "lab.lock");
  mkdirSync(directory, { recursive: true });
  assert.throws(() => labLock(root), /stale.*rm -r/u);
  writeFileSync(join(directory, "pid"), String(process.ppid));
  assert.throws(() => labLock(root), /Another lab command holds.*wait/u);
  const dead = String(await deadPid());
  writeFileSync(join(directory, "pid"), dead);
  assert.throws(() => labLock(root), /stale.*rm -r/u);
  assert.equal(readFileSync(join(directory, "pid"), "utf8"), dead);
});

void test("a release removes only a lock whose pid file still names this process", (t) => {
  const root = sandboxRoot(t);
  const directory = join(root, ".cache", "dev", "lab.lock");
  const release = labLock(root);
  writeFileSync(join(directory, "pid"), String(process.ppid));
  release();
  assert.equal(
    readFileSync(join(directory, "pid"), "utf8"),
    String(process.ppid),
  );
  writeFileSync(join(directory, "pid"), String(process.pid));
  release();
  assert.equal(existsSync(directory), false);
});

void test("the lab lock is refused when a link sits above it", (t) => {
  const root = sandboxRoot(t);
  const outside = sandboxRoot(t);
  mkdirSync(join(root, ".cache"));
  symlinkSync(outside, join(root, ".cache", "dev"));
  assert.throws(() => labLock(root), /symbolic link/u);
  assert.deepEqual(readdirSync(outside), []);
});

void test("a purge removes a Node's Session temporary folders and leaves neighbouring profiles' alone", (t) => {
  const { lab, node, root } = stagedLab(t);
  const directories = labDirectories(node, lab);
  const mine = join(profileTemporaryDirectory(directories), "0".repeat(12));
  const neighbour = join(
    dirname(directories.runtime),
    "ct",
    "f".repeat(16),
    "0".repeat(12),
  );
  mkdirSync(mine, { recursive: true });
  mkdirSync(neighbour, { recursive: true });
  purgeLab(root, lab);
  assert.equal(existsSync(profileTemporaryDirectory(directories)), false);
  assert.equal(existsSync(neighbour), true);
});

void test("a purge keeps a folder a linked Session temporary tree points to", (t) => {
  const { lab, node, root } = stagedLab(t);
  const directories = labDirectories(node, lab);
  const outsideRoot = sandboxRoot(t);
  const outside = join(outsideRoot, directories.hash);
  mkdirSync(outside, { recursive: true });
  symlinkSync(outsideRoot, join(dirname(directories.runtime), "ct"));
  purgeLab(root, lab);
  assert.equal(existsSync(outside), true);
});

void test("a purge keeps the folders a linked runtime root points to", (t) => {
  const { lab, node, root } = stagedLab(t);
  const directories = labDirectories(node, lab);
  const outside = sandboxRoot(t);
  const folders = [
    join(outside, directories.hash),
    join(outside, "ct", directories.hash),
  ];
  folders.forEach((path) => {
    mkdirSync(path, { recursive: true });
  });
  const runtimeRoot = dirname(directories.runtime);
  rmSync(runtimeRoot, { force: true, recursive: true });
  symlinkSync(outside, runtimeRoot);
  purgeLab(root, lab);
  folders.forEach((path) => {
    assert.equal(existsSync(path), true, path);
  });
});

void test("a purge keeps the folder a linked profile folder points to", (t) => {
  const { lab, node, root } = stagedLab(t);
  const directories = labDirectories(node, lab);
  const outside = join(sandboxRoot(t), directories.hash);
  mkdirSync(outside, { recursive: true });
  rmSync(directories.runtime, { force: true, recursive: true });
  symlinkSync(outside, directories.runtime);
  purgeLab(root, lab);
  assert.equal(existsSync(outside), true);
});

void test("a purge removes the lab root and the state homes and runtime folders of stopped Nodes", (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const { state } = labDirectories(node, lab);
  mkdirSync(state, { recursive: true });
  mkdirSync(stateHomeOf(node, lab), { recursive: true });
  purgeLab(root, lab);
  assert.equal(existsSync(labRoot(root)), false);
  assert.equal(existsSync(stateHomeOf(node, lab)), false);
  assert.equal(existsSync(runtime), false);
});

void test("prepareNode refuses a state home made before it that is not a private folder of yours, and accepts one at 0700", (t) => {
  const root = sandboxRoot(t);
  const lab = sandboxLab(t, root);
  const node = firstNode(lab);
  const home = stateHomeOf(node, lab);
  const prepare = () => {
    prepareNode({ lab, node, root });
  };
  mkdirSync(home, { recursive: true });
  chmodSync(home, 0o755);
  assert.throws(prepare, /state home .* that only you can use \(mode 0700\)/u);
  rmSync(home, { recursive: true });
  symlinkSync(sandboxRoot(t), home);
  assert.throws(prepare, /symbolic link|state home .* not a link/u);
  rmSync(home);
  mkdirSync(home, { mode: 0o700 });
  assert.doesNotThrow(prepare);
});

void test("a purge refuses a state home that is a link before it removes anything", (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  symlinkSync(sandboxRoot(t), stateHomeOf(node, lab));
  assert.throws(() => {
    purgeLab(root, lab);
  }, /state home .* not a link; nothing was purged/u);
  assert.equal(existsSync(runtime), true);
  assert.equal(existsSync(labRoot(root)), true);
});

void test("prepareNode refuses an XDG runtime directory that is not a private folder of yours before it makes the state home, and accepts one at 0700", (t) => {
  const root = sandboxRoot(t);
  const lab = sandboxLab(t, root);
  const node = firstNode(lab);
  const runtime = lab.runtimeDirectory ?? "";
  const prepare = () => {
    prepareNode({ lab, node, root });
  };
  const refusal =
    /the XDG_RUNTIME_DIR systemd-logind makes for you: a folder of yours at mode 0700 .* Nothing was started/u;
  chmodSync(runtime, 0o755);
  assert.throws(prepare, refusal);
  assert.equal(existsSync(stateHomeOf(node, lab)), false);
  chmodSync(runtime, 0o700);
  const moved = `${runtime}-real`;
  renameSync(runtime, moved);
  symlinkSync(moved, runtime);
  assert.throws(prepare, refusal);
  rmSync(runtime);
  renameSync(moved, runtime);
  assert.doesNotThrow(prepare);
});

void test("a purge removes only the state homes it found and checked, never one that appears while it runs", (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const home = stateHomeOf(node, lab);
  const original = fs.rmSync;
  // The state home appears while the purge removes the runtime folder.
  mock.method(
    fs,
    "rmSync",
    (
      /** @type {string} */ path,
      /** @type {import("node:fs").RmOptions} */ options,
    ) => {
      if (path === runtime) mkdirSync(home, { recursive: true });
      original(path, options);
    },
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  purgeLab(root, lab);
  assert.equal(existsSync(runtime), false);
  assert.equal(existsSync(home), true);
});

void test("a purge refuses while a Node runs or may be starting, and removes nothing", (t) => {
  const { lab, root, runtime } = stagedLab(t);
  mkdirSync(join(runtime, "instance.lock"));
  assert.throws(() => {
    purgeLab(root, lab);
  }, /not stopped/u);
  writeFileSync(
    join(runtime, "connection.json"),
    JSON.stringify({ pid: process.pid }),
  );
  assert.throws(() => {
    purgeLab(root, lab);
  }, /not stopped/u);
  assert.equal(existsSync(labRoot(root)), true);
  assert.equal(existsSync(runtime), true);
});

/**
 * A process that keeps a lab Node's descriptor for `runtime`.
 * @param {import("node:test").TestContext} t @param {string} runtime @param {string} [source]
 */
const runningProcess = (t, runtime, source = "setTimeout(() => {}, 60000)") => {
  const child = spawn(process.execPath, ["-e", source], { stdio: "ignore" });
  t.after(() => child.kill("SIGKILL"));
  const descriptor = join(runtime, "connection.json");
  writeFileSync(descriptor, JSON.stringify({ pid: child.pid }));
  return { child, descriptor };
};

void test("stop asks the Node to shut down and returns once its process exited", async (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const slow =
    "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 600)); setTimeout(() => {}, 60000)";
  const { child, descriptor } = runningProcess(t, runtime, slow);
  await delay(300);
  /** @type {Array<string>} */
  const requested = [];
  const outcome = await stopNode(
    { lab, node, root },
    {
      shutdown: (target) => {
        requested.push(target.node.profile);
        rmSync(descriptor);
        child.kill("SIGTERM");
        return Promise.resolve();
      },
    },
  );
  assert.equal(outcome, "stopped");
  assert.deepEqual(requested, [node.profile]);
  assert.equal(child.exitCode, 0, "stop returned before the process exited");
});

void test("stop leaves the process alone when the shutdown request fails", async (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const { child } = runningProcess(t, runtime);
  await assert.rejects(
    stopNode(
      { lab, node, root },
      { shutdown: () => Promise.reject(new Error("refused")) },
    ),
    /refused/u,
  );
  assert.equal(child.exitCode ?? "running", "running");
  assert.equal(child.signalCode ?? "running", "running");
});

void test("stop reports a Node that does not exit in time", async (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  runningProcess(t, runtime);
  await assert.rejects(
    stopNode(
      { lab, node, root },
      { drain: 300, shutdown: () => Promise.resolve() },
    ),
    /did not exit/u,
  );
});

void test("stop sends no request when the Node is stopped or may be starting", async (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  /** @type {Array<string>} */
  const requested = [];
  const shutdown = () => {
    requested.push(node.profile);
    return Promise.resolve();
  };
  assert.equal(
    await stopNode({ lab, node, root }, { shutdown }),
    "already stopped",
  );
  mkdirSync(join(runtime, "instance.lock"));
  await assert.rejects(
    stopNode({ lab, node, root }, { shutdown }),
    /nothing was stopped/u,
  );
  assert.deepEqual(requested, []);
});

void test("a CLI call that cannot start is a structured refusal that names no path", (t) => {
  const root = sandboxRoot(t);
  const lab = oneLab(root, join(root, "tmp"));
  const node = firstNode(lab);
  const result = bindCli({ lab, root })(node, ["status"]);
  assert.equal(result.status, 1);
  assert.equal(pick(result.value, "ok"), false);
  assert.equal(pick(result.value, "error", "code"), "cli_enoent");
  assert.equal(pick(result.value, "error", "retryable"), false);
  assert.ok(!JSON.stringify(result.value).includes(root));
});

void test("stop without a built SDK fails with a clear message and builds nothing", async (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const { child } = runningProcess(t, runtime);
  await assert.rejects(
    stopNode({ lab, node, root }),
    /SDK is not built.*pnpm dev:lab up/u,
  );
  assert.equal(child.exitCode ?? "running", "running");
  assert.equal(existsSync(join(root, "packages")), false);
});

/**
 * A recorded, stopped lab in a sandbox laid out like a linked dev worktree,
 * with no build output anywhere.
 * @param {import("node:test").TestContext} t
 */
const stoppedDevelopmentLab = (t, checkout = "checkout") => {
  const { root } = stagedLab(t, checkout);
  const administrative = join(root, "admin");
  mkdirSync(administrative);
  writeFileSync(join(administrative, "commondir"), ".\n");
  writeFileSync(join(root, ".git"), `gitdir: ${administrative}\n`);
  writeIsolation(root, { name: "alpha", profile: "dev-alpha-0a1b2c" });
  mock.method(console, "info", mock.fn());
  t.after(() => {
    mock.restoreAll();
  });
  return root;
};

/** A stand-in CLI that records its arguments, folder and environment in its folder, and exits 3. */
/**
 * A recorded environment without what macOS sets in every Node process as
 * it starts, whatever its parent passed.
 * @param {unknown} environment
 */
const withoutStartupVariables = (environment) =>
  typeof environment === "object" && environment !== null
    ? Object.fromEntries(
        Object.entries(environment).filter(
          ([name]) => name !== "__CF_USER_TEXT_ENCODING",
        ),
      )
    : environment;

const stubCliSource = `require("node:fs").writeFileSync("cli-call.json", JSON.stringify({ arguments: process.argv.slice(2), cwd: process.cwd(), env: process.env })); process.exit(3);`;

/** A stopped lab whose CLI artifacts are the stand-in, newer than any source, so nothing rebuilds. @param {import("node:test").TestContext} t */
const stubCliLab = (t) => {
  const root = stoppedDevelopmentLab(t);
  const lab = readLab(root);
  assert.ok(lab !== undefined);
  const node = firstNode(lab);
  const nodeFolder = labNodePaths(root, node.name).directory;
  mkdirSync(nodeFolder, { recursive: true });
  [
    "apps/cli/dist/development/cli.js",
    "packages/agent/dist/index.js",
    "packages/protocol/dist/index.js",
    "packages/sdk/dist/index.js",
  ].forEach((artifact) => {
    mkdirSync(dirname(join(root, artifact)), { recursive: true });
    writeFileSync(join(root, artifact), stubCliSource);
  });
  return { lab, node, nodeFolder, root };
};

void test("maia <n> runs this checkout's CLI with lab Node n's profile, environment and folder, and exits with its status", async (t) => {
  const { lab, node, nodeFolder, root } = stubCliLab(t);
  await assert.rejects(
    runLab(["maia", "1", "status"], root),
    /Lab Node 1 is not running; run pnpm dev:lab up/u,
  );
  runningProcess(t, labDirectories(node, lab).runtime);
  t.after(() => {
    process.exitCode = undefined;
  });
  await runLab(["maia", "1", "--", "project", "list"], root);
  assert.equal(process.exitCode, 3);
  const call = JSON.parse(
    readFileSync(join(nodeFolder, "cli-call.json"), "utf8"),
  );
  assert.deepEqual(pick(call, "arguments"), [
    "--profile",
    node.profile,
    "project",
    "list",
  ]);
  assert.equal(pick(call, "cwd"), nodeFolder);
  assert.deepEqual(
    withoutStartupVariables(pick(call, "env")),
    labEnvironment(node, lab),
  );
});

/** @typedef {Readonly<{ failUnits?: boolean; manager?: boolean; ps?: Readonly<{ status: number; stdout: string }>; units?: ReadonlyArray<readonly [prefix: string, state: string, directory: string]> }>} FakeHost */

/** A stand-in for systemctl, systemd-run and ps: it logs each call and answers from the host file; `stop` ends the unit. @param {string} hostFile @param {string} callsFile */
const fakeHostSource = (hostFile, callsFile) => `#!${process.execPath}
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const command = require("node:path").basename(process.argv[1] ?? "");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify([command, ...args]) + "\\n");
const host = JSON.parse(readFileSync(${JSON.stringify(hostFile)}, "utf8"));
if (command === "ps") {
  process.stdout.write(host.ps.stdout);
  process.exit(host.ps.status);
}
const unit = args.at(-1) ?? "";
const rule = host.units.find(([prefix]) => unit.startsWith(prefix));
const query = args.find((arg) => arg.startsWith("--property="))?.slice(11) ?? "";
if (!host.manager || (host.failUnits && query !== "Version")) {
  process.stderr.write("Failed to connect to user scope bus\\n");
  process.exit(1);
}
if (command === "systemctl" && args.includes("stop") && rule !== undefined) {
  rule[1] = "inactive";
  rule[2] = "";
  writeFileSync(${JSON.stringify(hostFile)}, JSON.stringify(host));
}
if (command === "systemctl" && args.includes("show")) {
  const values = { ActiveState: rule?.[1] ?? "inactive", Version: "259", WorkingDirectory: rule?.[2] ?? "" };
  const lines = query.split(",").map((name) => (args.includes("--value") ? values[name] : name + "=" + values[name]));
  process.stdout.write(lines.join("\\n") + "\\n");
}
`;

/**
 * Puts fake systemctl, systemd-run and ps first on PATH, so a whole lab
 * command runs against the host the test describes and never reaches the
 * real user manager. Each unit rule gives the state and working folder of the
 * units whose name starts with its prefix.
 * @param {import("node:test").TestContext} t @param {FakeHost} host
 */
const fakeHost = (t, host) => {
  const folder = mkdtempSync(join(tmpdir(), "maia-lab-host-"));
  t.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const hostFile = join(folder, "host.json");
  const callsFile = join(folder, "calls.log");
  /** @param {FakeHost} next */
  const change = (next) => {
    const defaults = {
      manager: true,
      ps: { status: 0, stdout: "" },
      units: [],
    };
    writeFileSync(hostFile, JSON.stringify({ ...defaults, ...next }));
  };
  change(host);
  writeFileSync(callsFile, "");
  ["ps", "systemctl", "systemd-run"].forEach((name) => {
    writeExecutable(join(folder, name), fakeHostSource(hostFile, callsFile));
  });
  setEnvironment(t, "PATH", `${folder}${delimiter}${process.env.PATH ?? ""}`);
  return { change, changes: () => startsAndStops(callsFile) };
};

/** The calls a fake host logged that start or stop something: systemd-run, and systemctl stop. @param {string} callsFile */
const startsAndStops = (callsFile) =>
  readFileSync(callsFile, "utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      /** @type {ReadonlyArray<string>} */
      const call = JSON.parse(line);
      return call;
    })
    .filter(
      ([command = "", ...arguments_]) =>
        command === "systemd-run" || arguments_.includes("stop"),
    )
    .map((call) => call.join(" "));

/** The lab record, which the test staged. @param {string} root */
const requireRecord = (root) => {
  const lab = readLab(root);
  assert.ok(lab !== undefined);
  return lab;
};

/** A saved lab sshd pid that is alive: this test's own process. @param {string} root */
const savedSshdPid = (root) => {
  const { pid } = labSshPaths(root);
  makeDirectory(root, dirname(pid));
  writeFileSync(pid, `${String(process.pid)}\n`);
  return process.pid;
};

const linuxUnits = delegatesCgroups ? false : "lab units run on Linux alone";

/** An active lab sshd unit that runs from another lab's folder. @type {FakeHost} */
const otherLabsSshd = {
  units: [["maia-dev-lab-sshd-", "active", "/other/.cache/dev/lab/ssh"]],
};

/** ps naming this lab's sshd configuration, for an sshd outside its unit. @param {string} root @returns {FakeHost} */
const sshdOutsideUnit = (root) => ({
  ps: { status: 0, stdout: `sshd -f ${labSshPaths(root).serverConfig} -E x\n` },
});

/** A build that leaves a mark, so a test sees whether the lab built, runs the shell line `also`, and exits `status`, a failure unless the test asks otherwise. @param {string} root @param {number} [status] @param {string} [also] */
const markedBuild = (root, status = 1, also = "") => {
  const built = join(root, "built");
  mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
  writeExecutable(
    join(root, "node_modules", ".bin", "turbo"),
    `#!/bin/sh\n${also}\ntouch '${built}'\nexit ${String(status)}\n`,
  );
  return built;
};

void test("down and down --purge never build the CLI, so a broken build cannot block a shutdown", async (t) => {
  const root = stoppedDevelopmentLab(t);
  fakeHost(t, {});
  await runLab(["down"], root);
  assert.equal(existsSync(labRoot(root)), true);
  await runLab(["down", "--purge"], root);
  assert.equal(existsSync(labRoot(root)), false);
});

void test(
  "down stops the lab's own sshd and Node units, each proved this lab's by its folder, then --purge removes the lab",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const node = firstNode(requireRecord(root));
    const host = fakeHost(t, {
      units: [
        [labSshdUnit(root), "active", labSshPaths(root).directory],
        [labUnit(node), "active", labNodePaths(root, node.name).directory],
      ],
    });
    await runLab(["down", "--purge"], root);
    assert.deepEqual(
      host.changes().sort(),
      [labSshdUnit(root), labUnit(node)]
        .map((unit) => `systemctl --user stop ${unit}`)
        .sort(),
    );
    assert.equal(existsSync(labRoot(root)), false);
  },
);

void test(
  "down stops no unit another lab owns, an sshd or a Node, even in a lab without --ssh, and refuses before it stops anything",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const node = firstNode(requireRecord(root));
    const host = fakeHost(t, otherLabsSshd);
    await assert.rejects(
      runLab(["down", "--purge"], root),
      /another lab owns it/u,
    );
    host.change({
      units: [[labUnit(node), "active", "/other/.cache/dev/lab/1"]],
    });
    await assert.rejects(
      runLab(["down", "--purge"], root),
      /another lab owns it/u,
    );
    assert.deepEqual(host.changes(), []);
    assert.equal(existsSync(labRoot(root)), true);
  },
);

void test(
  "down checks every lab process before it stops any: an sshd outside its unit leaves the lab's running Node unit alone",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const node = firstNode(requireRecord(root));
    const pid = savedSshdPid(root);
    const host = fakeHost(t, {
      ...sshdOutsideUnit(root),
      units: [
        [labUnit(node), "active", labNodePaths(root, node.name).directory],
      ],
    });
    await assert.rejects(
      runLab(["down", "--purge"], root),
      new RegExp(String.raw`pid ${String(pid)}\) runs outside its unit`, "u"),
    );
    assert.deepEqual(host.changes(), []);
    assert.equal(existsSync(labRoot(root)), true);
  },
);

void test("down --purge refuses when ps cannot list the lab sshd's saved pid, and stops and purges nothing", async (t) => {
  const root = stoppedDevelopmentLab(t);
  const pid = savedSshdPid(root);
  const host = fakeHost(t, { ps: { status: 2, stdout: "" } });
  await assert.rejects(
    runLab(["down", "--purge"], root),
    new RegExp(
      `ps could not list pid ${String(pid)} \\(exit 2\\).*nothing was started, stopped or purged`,
      "u",
    ),
  );
  assert.deepEqual(host.changes(), []);
  assert.equal(existsSync(labRoot(root)), true);
});

void test(
  "up --ssh refuses before it builds or starts anything: no user manager, an sshd unit whose state is unknown, between states or another lab's, or an sshd outside its unit",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const built = markedBuild(root);
    savedSshdPid(root);
    const host = fakeHost(t, {});
    /** @param {FakeHost} state @param {RegExp} refusal */
    const refuses = async (state, refusal) => {
      host.change(state);
      await assert.rejects(runLab(["up", "--ssh"], root), refusal);
    };
    await refuses({ manager: false }, /needs a systemd user manager/u);
    await refuses({ failUnits: true }, /is unknown \(Failed to connect/u);
    await refuses(
      { units: [["maia-dev-lab-sshd-", "activating", ""]] },
      /is activating, neither active nor ended/u,
    );
    await refuses(otherLabsSshd, /another lab owns it/u);
    await refuses(sshdOutsideUnit(root), /runs outside its unit/u);
    assert.deepEqual(host.changes(), []);
    assert.equal(existsSync(built), false);
  },
);

void test(
  "up --ssh refuses a missing OpenSSH or a checkout path that is not plain before it builds or starts anything",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t, "check out");
    const built = markedBuild(root);
    const host = fakeHost(t, {});
    const saved = { ...openSsh };
    t.after(() => {
      Object.assign(openSsh, saved);
    });
    const missing = join(root, "no-openssh");
    Object.assign(openSsh, { keygen: missing, ssh: missing, sshd: missing });
    await assert.rejects(
      runLab(["up", "--ssh"], root),
      /--ssh needs OpenSSH at .*no-openssh/u,
    );
    // Any file passes the presence check, which leaves the path check.
    const present = process.execPath;
    Object.assign(openSsh, { keygen: present, ssh: present, sshd: present });
    await assert.rejects(
      runLab(["up", "--ssh"], root),
      /check out is not a plain absolute path/u,
    );
    assert.deepEqual(host.changes(), []);
    assert.equal(existsSync(built), false);
  },
);

void test(
  "up refuses a lab Node whose own unit is active with no live descriptor, a start that timed out, before it builds anything",
  { skip: linuxUnits },
  async (t) => {
    const { node, root } = stubCliLab(t);
    const host = fakeHost(t, {
      units: [
        [labUnit(node), "active", labNodePaths(root, node.name).directory],
      ],
    });
    // A build that passes, so up gets as far as reporting the Node.
    const built = markedBuild(root, 0);
    await assert.rejects(
      runLab(["up"], root),
      new RegExp(
        String.raw`${labUnit(node)} is active, but its Node has no live descriptor`,
        "u",
      ),
    );
    assert.deepEqual(host.changes(), []);
    assert.equal(existsSync(built), false);
  },
);

void test(
  "up refuses a reused unit whose Node lost its live descriptor during the build, and starts nothing",
  { skip: linuxUnits },
  async (t) => {
    const { lab, node, root } = stubCliLab(t);
    const { runtime } = labDirectories(node, lab);
    const host = fakeHost(t, {
      units: [
        [labUnit(node), "active", labNodePaths(root, node.name).directory],
      ],
    });
    const { descriptor } = runningProcess(t, runtime);
    const built = markedBuild(root, 0, `rm -f '${descriptor}'`);
    await assert.rejects(
      runLab(["up"], root),
      /is active, but its Node has no live descriptor .*; nothing was started/u,
    );
    assert.equal(existsSync(built), true);
    assert.deepEqual(host.changes(), []);
  },
);

void test("startNodes refuses to reuse a detached Node, as on macOS, whose descriptor went away during the build", async (t) => {
  const { lab, root } = stagedLab(t);
  await assert.rejects(
    startNodes({ lab, portSlot: 1, root, runs: ["detached"] }),
    /Lab Node 1 ran when up began, but has no live descriptor now .*; nothing was started/u,
  );
});

void test(
  "up on Linux refuses a lab record without an XDG runtime directory before it builds anything, and never keeps state under TMPDIR",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const { runtimeDirectory: _recorded, ...older } = requireRecord(root);
    writeLab(root, older);
    const host = fakeHost(t, {});
    const built = markedBuild(root, 0);
    await assert.rejects(
      runLab(["up"], root),
      /keeps each Node's state home in \/.*This lab has none recorded\. Nothing was built or started/u,
    );
    assert.equal(existsSync(built), false);
    assert.deepEqual(host.changes(), []);
  },
);

/** A stand-in SDK where down imports it to ask a Node to shut down: it leaves a mark and fails. @param {string} root */
const markingSdk = (root) => {
  const asked = join(root, "shutdown-asked");
  const entry = join(root, "packages", "sdk", "dist", "node", "index.js");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(
    entry,
    `exports.connectNodeApi = () => { require("node:fs").writeFileSync(${JSON.stringify(asked)}, ""); throw new Error("stand-in SDK"); };\n`,
  );
  return asked;
};

/** Runs up, down and down --purge, each of which refuses with `refusal` before it builds, starts or stops anything or asks a Node to shut down. @param {import("node:test").TestContext} t @param {string} root @param {RegExp} refusal */
const refusesEveryCommand = async (t, root, refusal) => {
  const host = fakeHost(t, {});
  const built = markedBuild(root);
  const asked = markingSdk(root);
  await assert.rejects(runLab(["up"], root), refusal);
  await assert.rejects(runLab(["down"], root), refusal);
  await assert.rejects(runLab(["down", "--purge"], root), refusal);
  assert.deepEqual(host.changes(), []);
  assert.equal(existsSync(built), false);
  assert.equal(existsSync(asked), false);
  assert.equal(existsSync(labRoot(root)), true);
};

void test("a lab record from another checkout names that checkout's Nodes, so up, down and down --purge refuse it and leave its running Node alone", async (t) => {
  const root = stoppedDevelopmentLab(t);
  const other = stagedLab(t);
  runningProcess(t, other.runtime);
  writeLab(root, other.lab);
  await refusesEveryCommand(t, root, /names another checkout's Nodes/u);
});

void test("a lab record whose runtime folder is not your /run/user/<uid> makes up, down and down --purge refuse before they build, start or stop anything", async (t) => {
  const root = stoppedDevelopmentLab(t);
  writeLab(root, { ...requireRecord(root), runtimeDirectory: "/tmp/evil/r" });
  await refusesEveryCommand(
    t,
    root,
    /names \/tmp\/evil\/r as its XDG_RUNTIME_DIR/u,
  );
});

void test(
  "a live Node descriptor in this lab's runtime folder with no active unit of this lab makes up, down and down --purge refuse with its pid",
  { skip: linuxUnits },
  async (t) => {
    const root = stoppedDevelopmentLab(t);
    const lab = requireRecord(root);
    const { child } = runningProcess(
      t,
      labDirectories(firstNode(lab), lab).runtime,
    );
    await refusesEveryCommand(
      t,
      root,
      new RegExp(
        String.raw`Lab Node 1 \(pid ${String(child.pid)}\) runs outside its unit`,
        "u",
      ),
    );
  },
);

/** Waits until the launched process ended. @param {() => string | undefined} ended @returns {Promise<void>} */
const exited = async (ended) => {
  if (ended() !== undefined) return;
  await delay(50);
  await exited(ended);
};

/** A stand-in Node entry point that reports its launch environment and exits. */
const stubNodeSource = `const { existsSync, readFileSync } = await import("node:fs");
console.log(JSON.stringify({ cgroup: existsSync("/proc/self/cgroup") ? readFileSync("/proc/self/cgroup", "utf8").trim() : undefined, home: process.env.HOME, keys: Object.keys(process.env).sort(), range: /port_range = "([^"]*)"/u.exec(readFileSync(process.env.MAIA_HOME + "/profiles/" + process.argv[process.argv.indexOf("--profile") + 1] + "/config.toml", "utf8"))?.[1], tmp: process.env.TMPDIR }));`;

/**
 * Launches the stand-in Node of a sandbox checkout, as a child of the test or
 * in its delegated user unit.
 * @param {import("node:test").TestContext} t
 * @param {boolean} [delegate]
 */
const launchStub = (t, delegate = false) => {
  const { lab, node, root } = preparedNode(t);
  const entry = join(root, "services", "node", "dist", "bin", "maia-node.mjs");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, stubNodeSource);
  return {
    lab,
    launch: () =>
      launchNode({ lab, node, portRange: "21510-21519", root }, delegate),
    log: labNodePaths(root, node.name).log,
    node,
  };
};

/** The stand-in's report from its log. @param {string} log */
const stubReport = (log) => {
  const report = new Object(JSON.parse(readFileSync(log, "utf8")));
  return {
    cgroup: String(Reflect.get(report, "cgroup")),
    keys: /** @type {unknown} */ (Reflect.get(report, "keys")),
  };
};

void test("a lab Node starts with the allow-listed environment, its own HOME, TMPDIR and port share", async (t) => {
  setEnvironment(t, "MAIA_SESSION_CREDENTIAL", "hostile-credential");
  setEnvironment(t, "MAIA_NODE_TEST_GIT_DRIVER", "/hostile");
  const { lab, launch, log, node } = launchStub(t);
  await exited(launch());
  const text = readFileSync(log, "utf8");
  assert.ok(!text.includes("hostile"), "a hostile variable reached the Node");
  const report = /** @type {unknown} */ (JSON.parse(text));
  assert.equal(Reflect.get(new Object(report), "home"), node.home);
  assert.equal(Reflect.get(new Object(report), "range"), "21510-21519");
  assert.equal(Reflect.get(new Object(report), "tmp"), lab.tmpdir);
  assert.equal(statSync(log).mode & 0o777, 0o600);
});

const userManager =
  delegatesCgroups &&
  spawnSync("systemctl", ["--user", "show", "--property=Version", "--value"])
    .status === 0;

void test(
  "on Linux a lab Node runs in the node subgroup of its own delegated user unit, with the lab environment alone",
  { skip: userManager ? false : "no systemd user manager answers here" },
  async (t) => {
    setEnvironment(t, "MAIA_SESSION_CREDENTIAL", "hostile-credential");
    const { lab, launch, log, node } = launchStub(t, true);
    t.after(() => {
      stopUnit(labUnit(node));
    });
    await exited(launch());
    const { cgroup, keys } = stubReport(log);
    assert.ok(cgroup.endsWith(`/${labUnit(node)}/node`), cgroup);
    assert.deepEqual(keys, Object.keys(labEnvironment(node, lab)).sort());
    assert.equal(statSync(log).mode & 0o777, 0o600);
  },
);

/** A stand-in Node with a worker: each logs the SIGTERM it gets, once both say they are ready. */
const sleeperScript = `/bin/sh -c "trap 'echo worker-term; exit 0' TERM; echo worker-ready; /bin/sleep 120 & wait" & trap 'echo node-term; exit 0' TERM; echo node-ready; wait`;

/** Starts the stand-in in a unit with the lab's properties, from the Node's folder as a lab Node runs; returns systemd-run's status. @param {string} unit @param {string} log @param {string} directory */
const startSleeper = (unit, log, directory) =>
  spawnSync("systemd-run", [
    "--user",
    ...unitArguments({
      command: ["/bin/sh", "-c", sleeperScript],
      directory,
      environment: {},
      log,
      properties: nodeUnitProperties,
      unit,
    }),
  ]).status;

/** @param {string} log */
const bothReady = async (log) => {
  const text = existsSync(log) ? readFileSync(log, "utf8") : "";
  if (text.includes("node-ready") && text.includes("worker-ready")) return;
  await delay(50);
  await bothReady(log);
};

void test(
  "on Linux down sends SIGTERM to the Node alone, ends the rest of its unit, and stops a Node outside a unit through its shutdown request",
  { skip: userManager ? false : "no systemd user manager answers here" },
  async (t) => {
    const { lab, node, root } = preparedNode(t);
    const unit = labUnit(node);
    const log = join(root, "unit.log");
    t.after(() => {
      stopUnit(unit);
    });
    assert.equal(
      startSleeper(unit, log, labNodePaths(root, node.name).directory),
      0,
    );
    await bothReady(log);
    assert.equal(await stopLabNode({ lab, node, root }), "stopped");
    assert.equal(unitEnded(unit), true);
    const signalled = readFileSync(log, "utf8")
      .split("\n")
      .filter((line) => line.endsWith("-term"));
    assert.deepEqual(signalled, ["node-term"]);
    assert.equal(await stopLabNode({ lab, node, root }), "already stopped");
  },
);

/** A checkout in a new private folder under this checkout's .cache, since sshd's StrictModes refuses a key under /tmp. @param {import("node:test").TestContext} t */
const sshSandboxRoot = (t) => {
  const cache = join(
    fileURLToPath(new URL("../../..", import.meta.url)),
    ".cache",
  );
  mkdirSync(cache, { recursive: true });
  const sandbox = mkdtempSync(join(cache, "lab-sshd-test-"));
  t.after(() => {
    rmSync(sandbox, { force: true, recursive: true });
  });
  const root = join(sandbox, "checkout");
  mkdirSync(root);
  return root;
};

/** A loopback port no listener holds right now. */
const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  server.close();
  return typeof address === "object" && address !== null ? address.port : 0;
};

/** Whether the process exits within 10 s. @param {number} pid @param {number} [left] */
const exits = async (pid, left = 50) => {
  if (!processIsAlive(pid)) return true;
  if (left === 0) return false;
  await delay(200);
  return exits(pid, left - 1);
};

/** Opens `ssh lab-1` with a command that waits on its input, as an idle bridge does; returns the remote process's pid. @param {import("node:test").TestContext} t @param {string} root */
const holdSession = async (t, root) => {
  const session = spawn(
    join(labSshPaths(root).bin, "ssh"),
    ["-T", "-oBatchMode=yes", "lab-1", "echo $$; exec cat"],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  t.after(() => {
    session.kill();
  });
  const [line] = await once(createInterface({ input: session.stdout }), "line");
  return Number(line);
};

const sshLive =
  userManager && Object.values(openSsh).every((path) => existsSync(path))
    ? false
    : "needs a systemd user manager and OpenSSH";

void test(
  "on Linux down ends every session the lab sshd accepted, an idle bridge too, before purge removes the lab",
  {
    skip: sshLive,
    timeout: 60_000,
  },
  async (t) => {
    const root = sshSandboxRoot(t);
    const lab = oneLab(root, join(root, "tmp"));
    const port = await freePort();
    t.after(() => {
      stopUnit(labSshdUnit(root));
    });
    prepareNode({ lab, node: firstNode(lab), root });
    await startSshd({ lab, port, root });
    const pid = await holdSession(t, root);
    assert.equal(processIsAlive(pid), true);
    assert.equal(stopSshd(root), "stopped");
    assert.equal(await exits(pid), true);
    assert.equal(unitEnded(labSshdUnit(root)), true);
    purgeLab(root, lab);
    assert.equal(existsSync(labRoot(root)), false);
  },
);

void test("on Linux a Node's unit refuses to start without a user manager, and names the fix", (t) => {
  setEnvironment(t, "XDG_RUNTIME_DIR", join(sandboxRoot(t), "absent"));
  const launch = {
    command: ["/bin/true"],
    directory: "/",
    environment: {},
    log: "/dev/null",
    properties: nodeUnitProperties,
    unit: "maia-absent.service",
  };
  assert.throws(() => {
    startUnit(launch);
  }, /could not start maia-absent\.service .*enable-linger/u);
});

void test("a log file that is a link is refused, and nothing is written through it", (t) => {
  const { launch, log } = launchStub(t);
  const target = join(sandboxRoot(t), "target");
  symlinkSync(target, log);
  assert.throws(launch, /ELOOP/u);
  assert.equal(existsSync(target), false);
});

void test("the key command may be a private executable file", (t) => {
  const good = join(sandboxRoot(t), "key-command");
  writeExecutable(good, "#!/bin/sh\n");
  assert.doesNotThrow(() => {
    assertKeyCommand(good);
  });
});

void test("the key command is refused when it is open to others or not a file", (t) => {
  const root = sandboxRoot(t);
  const good = join(root, "key-command");
  writeExecutable(good, "#!/bin/sh\n");
  const link = join(root, "link");
  symlinkSync(good, link);
  const directory = join(root, "directory");
  mkdirSync(directory, { mode: 0o700 });
  const modes = [0o750, 0o705, 0o770, 0o600].map((mode) => {
    const path = join(root, `mode-${mode.toString(8)}`);
    writeExecutable(path, "#!/bin/sh\n", mode);
    return path;
  });
  [...modes, link, directory, join(root, "missing"), "relative", ""].forEach(
    (path) => {
      assert.throws(
        () => {
          assertKeyCommand(path);
        },
        /MAIA_LAB_GATEWAY_KEY_COMMAND must be/u,
        path,
      );
    },
  );
});

void test("a key command path that cannot be read gives the same refusal, without the path", (t) => {
  if (process.getuid?.() === 0) {
    t.skip("root can read every folder");
    return;
  }
  const locked = join(sandboxRoot(t), "locked");
  mkdirSync(locked);
  writeExecutable(join(locked, "key-command"), "#!/bin/sh\n");
  chmodSync(locked, 0o000);
  try {
    assert.throws(
      () => {
        assertKeyCommand(join(locked, "key-command"));
      },
      (error) =>
        error instanceof Error &&
        error.message.startsWith("MAIA_LAB_GATEWAY_KEY_COMMAND must be") &&
        !error.message.includes(locked),
    );
  } finally {
    chmodSync(locked, 0o700);
  }
});

void test("the key command is refused when another user owns it", (t) => {
  const good = join(sandboxRoot(t), "key-command");
  writeExecutable(good, "#!/bin/sh\n");
  const uid = process.getuid?.() ?? 0;
  mock.method(
    /** @type {{ getuid: () => number }} */ (process),
    "getuid",
    () => uid + 1,
  );
  t.after(() => {
    mock.restoreAll();
  });
  assert.throws(() => {
    assertKeyCommand(good);
  }, /you own/u);
});

/** The four lab variables, valid, with the key command inside the sandbox. @param {string} keyCommand */
const validLabVariables = (keyCommand) =>
  Object.fromEntries([
    ["MAIA_LAB_CLAUDE_MODEL", "claude-model"],
    ["MAIA_LAB_CODEX_MODEL", "codex-model"],
    ["MAIA_LAB_GATEWAY_KEY_COMMAND", keyCommand],
    ["MAIA_LAB_GATEWAY_URL", "https://gateway.example.invalid:8443"],
  ]);

void test("the lab configuration names every missing variable", () => {
  assert.throws(
    () => readLabConfiguration({}),
    /MAIA_LAB_CLAUDE_MODEL, MAIA_LAB_CODEX_MODEL, MAIA_LAB_GATEWAY_URL, MAIA_LAB_GATEWAY_KEY_COMMAND/u,
  );
  assert.throws(
    () =>
      readLabConfiguration({
        ...validLabVariables("/missing"),
        ...Object.fromEntries([["MAIA_LAB_GATEWAY_URL", ""]]),
      }),
    /need MAIA_LAB_GATEWAY_URL in/u,
  );
});

void test("the lab configuration reads the gateway and models", (t) => {
  const keyCommand = join(sandboxRoot(t), "key-command");
  writeExecutable(keyCommand, "#!/bin/sh\n");
  assert.deepEqual(readLabConfiguration(validLabVariables(keyCommand)), {
    claudeModel: "claude-model",
    codexModel: "codex-model",
    gatewayUrl: "https://gateway.example.invalid:8443",
    keyCommand,
  });
});

void test("the lab configuration rejects credentials in the URL without echoing them", (t) => {
  const keyCommand = join(sandboxRoot(t), "key-command");
  writeExecutable(keyCommand, "#!/bin/sh\n");
  const credentials = Object.fromEntries([
    ["MAIA_LAB_GATEWAY_URL", "https://user:hunter2@gateway.example.invalid"],
  ]);
  assert.throws(
    () =>
      readLabConfiguration({
        ...validLabVariables(keyCommand),
        ...credentials,
      }),
    (error) =>
      error instanceof Error &&
      !error.message.includes("hunter2") &&
      error.message.includes("without credentials"),
  );
  assert.throws(
    () =>
      readLabConfiguration({
        ...validLabVariables(keyCommand),
        ...Object.fromEntries([["MAIA_LAB_CODEX_MODEL", "--help"]]),
      }),
    /model ids/u,
  );
});

void test("scrubbing removes the four lab variables and nothing else", () => {
  const kept = Object.fromEntries([["PATH", "/bin"]]);
  const environment = { ...validLabVariables("/key-command"), ...kept };
  scrubLabEnvironment(environment);
  assert.deepEqual(environment, kept);
});

/** The fake CLI's source: a script that records its standard input and launch details. */
const fakeCliSource = `const { readFileSync, writeFileSync } = require("node:fs");
const input = readFileSync(0, "utf8");
writeFileSync(process.env.HOME + "/custody", input);
writeFileSync(process.env.HOME + "/observed.json", JSON.stringify({ argv: process.argv, env: process.env }));
console.log(JSON.stringify({ ok: true, result: { result: { keyCustody: "stored" } } }));
`;

/**
 * A repository root with a fake CLI and a key command that prints the sentinel
 * and exits with `keyExit`.
 * @param {string} root @param {number} keyExit
 */
const fakeKeyPlumbing = (root, keyExit) => {
  const lab = oneLab(root, root);
  const node = firstNode(lab);
  const cli = join(root, "apps", "cli", "dist", "development", "cli.js");
  mkdirSync(dirname(cli), { recursive: true });
  mkdirSync(node.home, { recursive: true });
  writeFileSync(cli, fakeCliSource);
  const keyCommand = join(root, "key-command");
  writeExecutable(
    keyCommand,
    `#!/bin/sh\nenv > '${join(root, "key-env")}'\nprintf '%s\\n' '${sentinel}'\nexit ${String(keyExit)}\n`,
  );
  const configuration = {
    claudeModel: "claude-model",
    codexModel: "codex-model",
    gatewayUrl: "https://gateway.example.invalid",
    keyCommand,
  };
  return { configuration, lab, node, root };
};

void test("the key reaches the custody file through standard input only", async (t) => {
  const root = sandboxRoot(t);
  setEnvironment(t, "MAIA_SESSION_CREDENTIAL", "hostile-credential");
  const options = fakeKeyPlumbing(root, 0);
  assert.equal(await storeKey(options), "stored");
  assert.equal(
    readFileSync(join(options.node.home, "custody"), "utf8"),
    `${sentinel}\n`,
  );
  const observed = readFileSync(
    join(options.node.home, "observed.json"),
    "utf8",
  );
  assert.ok(
    !observed.includes(sentinel),
    "the key is in the CLI's argv or env",
  );
  assert.ok(!observed.includes("hostile-credential"));
  assert.ok(observed.includes("--api-key-stdin"));
});

void test("the key command runs with the allow-listed environment", async (t) => {
  const root = sandboxRoot(t);
  setEnvironment(t, "MAIA_SESSION_CREDENTIAL", "hostile-credential");
  await storeKey(fakeKeyPlumbing(root, 0));
  const environment = readFileSync(join(root, "key-env"), "utf8");
  assert.ok(!environment.includes("hostile-credential"));
  assert.ok(!environment.includes("MAIA_"), "the key command inherited MAIA_*");
});

void test("a key command that cannot start is reported without its path", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 0);
  const { keyCommand } = options.configuration;
  writeExecutable(keyCommand, "#!/nonexistent/interpreter\n");
  await assert.rejects(
    storeKey(options),
    (error) =>
      error instanceof Error &&
      error.message.includes("could not be started") &&
      !error.message.includes(keyCommand),
  );
});

void test("a key command that others can write is refused at the spawn", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 0);
  chmodSync(options.configuration.keyCommand, 0o777);
  await assert.rejects(
    storeKey(options),
    /MAIA_LAB_GATEWAY_KEY_COMMAND must be/u,
  );
});

void test("a key command others may read or run is refused with its mode and the fix, without its path", (t) => {
  const root = sandboxRoot(t);
  /** @type {ReadonlyArray<readonly [number, string]>} */
  const cases = [
    [0o755, "0755"],
    [0o600, "0600"],
  ];
  cases.forEach(([mode, shown]) => {
    const path = join(root, `key-${shown}`);
    writeExecutable(path, "#!/bin/sh\n", mode);
    assert.throws(
      () => {
        assertKeyCommand(path);
      },
      (error) =>
        error instanceof Error &&
        error.message.includes(`It has mode ${shown}: run chmod 700 on it`) &&
        !error.message.includes(root),
    );
  });
});

void test("a key command that fails names HOME, which it runs without, and the wrapper that fixes it", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 1);
  await assert.rejects(storeKey(options), (error) => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /key command exit 1/u);
    assert.match(error.message, /runs without HOME/u);
    assert.match(error.message, /0700 wrapper .* sets HOME/u);
    assert.ok(!error.message.includes(options.configuration.keyCommand));
    return true;
  });
});

/** A login that refuses at once, reading nothing, as on a bad gateway URL. */
const refusingCliSource = `process.stderr.write(JSON.stringify({ ok: false, error: { code: "invalid_argument", message: "refused" } }));
process.exit(64);
`;

void test("a login that fails first is reported as the login's failure, not the key command's", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 0);
  writeFileSync(
    join(options.root, "apps", "cli", "dist", "development", "cli.js"),
    refusingCliSource,
  );
  writeExecutable(options.configuration.keyCommand, "#!/bin/sh\nexec yes\n");
  await assert.rejects(storeKey(options), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(
      error.message,
      "login gateway failed: login exit 64 invalid_argument.",
    );
    return true;
  });
});

void test("a login that fails first is the failure where SIGPIPE is ignored, so the key command loses its reader with an exit code", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 0);
  writeFileSync(
    join(options.root, "apps", "cli", "dist", "development", "cli.js"),
    refusingCliSource,
  );
  // As on a CI runner that ignores SIGPIPE: yes gets EPIPE and exits 1.
  writeExecutable(
    options.configuration.keyCommand,
    "#!/bin/sh\ntrap '' PIPE\nexec yes\n",
  );
  await assert.rejects(storeKey(options), (error) => {
    assert.ok(error instanceof Error);
    assert.equal(
      error.message,
      "login gateway failed: login exit 64 invalid_argument.",
    );
    return true;
  });
});

/** A login that reads its input to the end, then refuses, as on an empty key. */
const emptyKeyCliSource = `require("node:fs").readFileSync(0);
process.stderr.write(JSON.stringify({ ok: false, error: { code: "invalid_argument", message: "empty" } }));
process.exit(64);
`;

void test("a key command that fails first is the failure though the login then fails too", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 0);
  writeFileSync(
    join(options.root, "apps", "cli", "dist", "development", "cli.js"),
    emptyKeyCliSource,
  );
  writeExecutable(options.configuration.keyCommand, "#!/bin/sh\nexit 1\n");
  await assert.rejects(
    storeKey(options),
    /^Error: login gateway failed: key command exit 1, so the login read no key and nothing was stored \(login exit 64 invalid_argument\)\. The key command runs without HOME/u,
  );
});

void test("a login that failed while the key command still ran is the failure, however the key command ended, but a timeout reads as such", () => {
  const login = "exit 64 invalid_argument";
  /** @type {ReadonlyArray<{ keySignal?: NodeJS.Signals; keyStatus?: number }>} */ ([
    { keySignal: "SIGPIPE" },
    { keyStatus: 1 },
    { keyStatus: 141 },
  ]).forEach((end) => {
    assert.equal(
      keyFailure({ ...end, login, loginFirst: true, loginStatus: 64 }),
      `login ${login}.`,
    );
  });
  assert.match(
    keyFailure({
      keySignal: "SIGTERM",
      login,
      loginFirst: true,
      loginStatus: 64,
    }) ?? "",
    /^the key command did not finish within 30 s/u,
  );
});

void test("a key command's timeout or other signal reads as such", () => {
  const login = "exit 64 invalid_argument";
  assert.equal(
    keyFailure({ keyStatus: 0, login: "exit 0", loginStatus: 0 }),
    undefined,
  );
  assert.match(
    keyFailure({ keySignal: "SIGTERM", login, loginStatus: 64 }) ?? "",
    /^the key command did not finish within 30 s \(login exit 64/u,
  );
  assert.match(
    keyFailure({ keySignal: "SIGKILL", login, loginStatus: 64 }) ?? "",
    /^the key command ended with SIGKILL/u,
  );
});

void test("a key command that exits with a code of its own keeps the login's failure in the report", () => {
  assert.match(
    keyFailure({
      keyStatus: 1,
      login: "exit 64 invalid_argument",
      loginStatus: 64,
    }) ?? "",
    /^key command exit 1, so the login read no key and nothing was stored \(login exit 64 invalid_argument\)\. The key command runs without HOME/u,
  );
});

void test("a key command that fails after the login stored its output says so", () => {
  assert.match(
    keyFailure({ keyStatus: 2, login: "exit 0", loginStatus: 0 }) ?? "",
    /^key command exit 2, so the login stored what it printed, so check that key\./u,
  );
});

void test("a failing key command reports without the key", async (t) => {
  const options = fakeKeyPlumbing(sandboxRoot(t), 3);
  await assert.rejects(
    storeKey(options),
    (error) =>
      error instanceof Error &&
      error.message.includes("key command exit 3") &&
      !error.message.includes(sentinel),
  );
});
