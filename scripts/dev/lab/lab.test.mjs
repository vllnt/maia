import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import console from "node:console";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import process from "node:process";
import test, { mock } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { writeIsolation } from "../isolation.mjs";
import { portBlock } from "../ports.mjs";

import { bindCli } from "./cli.mjs";
import {
  assertKeyCommand,
  readLabConfiguration,
  scrubLabEnvironment,
  storeKey,
} from "./connect.mjs";
import { pick } from "./json.mjs";
import {
  launchNode,
  parseLabArguments,
  prepareNode,
  purgeLab,
  runLab,
  stopNode,
} from "./lab.mjs";
import {
  assertNodeDirectories,
  assertNoSymlinks,
  assertSocketPaths,
  busyLabNode,
  inheritedEnvironment,
  labDirectories,
  labEnvironment,
  labLock,
  labNodePaths,
  labRoot,
  labStateHome,
  makeDirectory,
  planLab,
  portShares,
  readLab,
  writeLab,
} from "./record.mjs";

const sentinel = "sentinel-lab-key-0123456789abcdef";

/** @param {import("node:test").TestContext} t */
const sandboxRoot = (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "maia-lab-test-")));
  t.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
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

/** @param {string} root @param {string} [temporary] */
const oneLab = (root, temporary = "/lab/tmp") =>
  planLab({ count: 1, root, suffix: () => "abcdef", tmpdir: temporary });

/** @param {import("./record.mjs").Lab} lab */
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
const stagedLab = (t) => {
  const root = sandboxRoot(t);
  const lab = oneLab(root, join(root, "tmp"));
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
  assert.deepEqual(parseLabArguments(["up"]), { command: "up" });
  assert.deepEqual(parseLabArguments(["up", "--nodes", "2"]), {
    command: "up",
    nodes: 2,
  });
  assert.deepEqual(parseLabArguments(["status"]), { command: "status" });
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

void test("rejects every other argument shape", () => {
  [
    [],
    ["unknown"],
    ["up", "--nodes"],
    ["up", "--nodes", "0"],
    ["up", "--nodes", "5"],
    ["up", "--nodes", "two"],
    ["up", "--purge"],
    ["status", "--yes"],
    ["status", "--json"],
    ["down", "--force"],
    ["connect", "--yes", "--live"],
    ["maia", "1", "--", "status"],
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
    "MAIA_NODE_TEST_RUNTIME_ROOT",
    "MAIA_PORT_RANGE",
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

void test("a lab Node gets its own HOME, MAIA_HOME and state home, and the TMPDIR recorded at startup", () => {
  const lab = oneLab("/checkout");
  const node = firstNode(lab);
  const environment = labEnvironment(node, lab, hostileEnvironment);
  assert.deepEqual(
    environment,
    Object.fromEntries([
      ...Object.entries(inheritedEnvironment(hostileEnvironment)),
      ["HOME", node.home],
      ["MAIA_HOME", node.maiaHome],
      ["TMPDIR", "/lab/tmp"],
      ["XDG_STATE_HOME", labStateHome(node, lab)],
    ]),
  );
  assert.match(
    environment.XDG_STATE_HOME ?? "",
    /^\/lab\/tmp\/ml-[\da-f]{6}$/u,
  );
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

void test("plans one profile per Node that matches the lab pattern", () => {
  const { nodes } = planLab({
    count: 4,
    root: "/checkout",
    suffix: () => "abcdef",
    tmpdir: "/tmp",
  });
  assert.deepEqual(
    nodes.map(({ name, profile }) => [name, profile]),
    ["1", "2", "3", "4"].map((name) => [name, `dev-lab-${name}-abcdef`]),
  );
  assert.match(
    planLab({ count: 1, root: "/checkout", tmpdir: "/tmp" }).nodes[0]
      ?.profile ?? "",
    /^dev-lab-1-[0-9a-f]{6}$/u,
  );
});

void test("the lab record round-trips at mode 0600 with the TMPDIR it was started under", (t) => {
  const root = sandboxRoot(t);
  const lab = planLab({
    count: 2,
    root,
    suffix: () => "abcdef",
    tmpdir: "/lab/tmp",
  });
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

void test("the lab record rejects a tampered Node or temporary directory", (t) => {
  const root = sandboxRoot(t);
  const lab = oneLab(root);
  writeLab(root, lab);
  const record = join(labRoot(root), "lab.json");
  const node = { profile: "dev-lab-1-abcdef" };
  [
    { nodes: [{ profile: "dev-lab-1-ABCDEF" }], tmpdir: "/lab/tmp" },
    { nodes: [{ profile: "dev-lab-2-abcdef" }], tmpdir: "/lab/tmp" },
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
  const lab = oneLab(root, join(root, "tmp"));
  const node = firstNode(lab);
  prepareNode({ lab, node, root });
  return { lab, node, root };
};

void test("prepares the Node's folders at mode 0700", (t) => {
  const { lab, node } = preparedNode(t);
  [
    dirname(node.home),
    node.home,
    node.maiaHome,
    labStateHome(node, lab),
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
 * @param {import("./record.mjs").LabNode} node @param {import("./record.mjs").Lab} lab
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
  /** @param {number} count */
  const entries = (count) =>
    [bin, ...Array.from({ length: count - 1 }, () => directory)].join(
      delimiter,
    );
  setSearchPath(entries(64));
  allowed(link, real);
  setSearchPath(entries(65));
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

void test("socket paths over the OS limit are refused", () => {
  const long = `/${"a".repeat(90)}`;
  assert.throws(() => {
    assertSocketPaths(oneLab("/checkout", long));
  }, /socket path/u);
  assert.doesNotThrow(() => {
    assertSocketPaths(oneLab("/checkout", "/tmp"));
  });
});

void test(
  "a coding Claude Code Session's sandbox sockets fit under a lab Node's state, whatever the checkout's path",
  { skip: process.platform !== "linux" },
  () => {
    const lab = oneLab(`/${"c".repeat(60)}`, "/tmp");
    const { state } = labDirectories(firstNode(lab), lab);
    const socket = join(
      state,
      "ct",
      "0".repeat(12),
      `claude-socks-${"0".repeat(16)}.sock`,
    );
    assert.ok(Buffer.byteLength(socket) <= 107, socket);
    assert.throws(() => {
      assertSocketPaths(oneLab("/checkout", `/${"t".repeat(30)}`));
    }, /107 bytes; start from a shorter TMPDIR/u);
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

void test("a purge removes the lab root and the state homes and runtime folders of stopped Nodes", (t) => {
  const { lab, node, root, runtime } = stagedLab(t);
  const { state } = labDirectories(node, lab);
  mkdirSync(state, { recursive: true });
  mkdirSync(labStateHome(node, lab), { recursive: true });
  purgeLab(root, lab);
  assert.equal(existsSync(labRoot(root)), false);
  assert.equal(existsSync(labStateHome(node, lab)), false);
  assert.equal(existsSync(runtime), false);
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
const stoppedDevelopmentLab = (t) => {
  const { root } = stagedLab(t);
  const administrative = join(root, "admin");
  mkdirSync(administrative);
  writeFileSync(join(root, ".git"), `gitdir: ${administrative}\n`);
  writeIsolation(root, { name: "alpha", profile: "dev-alpha-0a1b2c" });
  mock.method(console, "info", mock.fn());
  t.after(() => {
    mock.restoreAll();
  });
  return root;
};

void test("down and down --purge never build the CLI, so a broken build cannot block a shutdown", async (t) => {
  const root = stoppedDevelopmentLab(t);
  await runLab(["down"], root);
  assert.equal(existsSync(labRoot(root)), true);
  await runLab(["down", "--purge"], root);
  assert.equal(existsSync(labRoot(root)), false);
});

/** Waits until the launched process exited. @param {{ code: number | undefined }} exit @returns {Promise<void>} */
const exited = async (exit) => {
  if (exit.code !== undefined) return;
  await delay(50);
  await exited(exit);
};

/** A stand-in Node entry point that reports its launch environment and exits. */
const stubNodeSource = `console.log(JSON.stringify({ home: process.env.HOME, keys: Object.keys(process.env).sort(), range: process.env.MAIA_PORT_RANGE, tmp: process.env.TMPDIR }));`;

/**
 * Launches the stand-in Node of a sandbox checkout.
 * @param {import("node:test").TestContext} t
 */
const launchStub = (t) => {
  const { lab, node, root } = preparedNode(t);
  const entry = join(root, "services", "node", "dist", "bin", "maia-node.mjs");
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, stubNodeSource);
  return {
    lab,
    launch: () => launchNode({ lab, node, portRange: "21510-21519", root }),
    log: labNodePaths(root, node.name).log,
    node,
  };
};

void test("a lab Node starts with the allow-listed environment, its own HOME, TMPDIR and port share", async (t) => {
  setEnvironment(t, "MAIA_SESSION_CREDENTIAL", "hostile-credential");
  setEnvironment(t, "MAIA_NODE_TEST_RUNTIME_ROOT", "/hostile");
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
