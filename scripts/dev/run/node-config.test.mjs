import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath, URL } from "node:url";

import {
  ensureProfileConfig,
  withNodePortRange,
  withNodeSetting,
  writeNodePortRange,
  writeNodeSetting,
} from "./node-config.mjs";

const RANGE = "20310-20399";
const LINE = `port_range = "${RANGE}"`;

void test("each file gets the range under [node] and keeps its other lines", () => {
  /** @type {ReadonlyArray<readonly [string, string]>} */
  const cases = [
    ["", `[node]\n${LINE}\n`],
    ['[log]\nlevel = "debug"\n', `[log]\nlevel = "debug"\n\n[node]\n${LINE}\n`],
    [
      "[node]\nmax_active_sessions = 3\n",
      `[node]\n${LINE}\nmax_active_sessions = 3\n`,
    ],
    [
      '[node]\nmax_active_sessions = 3\n  port_range = "41000-41999"\n',
      `[node]\nmax_active_sessions = 3\n${LINE}\n`,
    ],
    [
      '[node] # limits\nmax_active_sessions = 3\n\n[log]\nlevel = "warn"\n',
      `[node] # limits\n${LINE}\nmax_active_sessions = 3\n\n[log]\nlevel = "warn"\n`,
    ],
    [
      '[log]\nlevel = "warn"\n[node]\nmax_active_sessions = 3',
      `[log]\nlevel = "warn"\n[node]\n${LINE}\nmax_active_sessions = 3\n`,
    ],
  ];
  cases.forEach(([text, expected]) => {
    assert.equal(withNodePortRange(text, RANGE), expected, text);
  });
});

void test("a port_range under another table is left alone", () => {
  assert.equal(
    withNodePortRange('[other]\nport_range = "x"\n', RANGE),
    `[other]\nport_range = "x"\n\n[node]\nport_range = "${RANGE}"\n`,
  );
});

void test("the file is created private to the user, and a second write changes nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    const target = { maiaHome: home, profile: "default" };
    writeNodePortRange(target, RANGE);
    const path = join(home, "config.toml");
    const first = readFileSync(path, "utf8");
    assert.equal(first, `[node]\nport_range = "${RANGE}"\n`);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(home).mode & 0o777, 0o700);
    writeNodePortRange(target, RANGE);
    assert.equal(readFileSync(path, "utf8"), first);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("sets any [node] key and reports whether the file changed", () => {
  assert.equal(
    withNodeSetting("[node]\nmax_load_per_cpu = 1\n", "max_load_per_cpu", "4"),
    "[node]\nmax_load_per_cpu = 4\n",
  );
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    const target = { maiaHome: home, profile: "default" };
    assert.equal(writeNodeSetting(target, "max_load_per_cpu", "4"), true);
    assert.equal(writeNodeSetting(target, "max_load_per_cpu", "4"), false);
    writeNodePortRange(target, RANGE);
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      `[node]\n${LINE}\nmax_load_per_cpu = 4\n`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a named profile's settings go into its own file, which starts as a private copy of the home's", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    mkdirSync(home, { mode: 0o700 });
    const shared = '[log]\nlevel = "debug"\n\n[runtime]\nroot = "/srv/dev"\n';
    writeFileSync(join(home, "config.toml"), shared);
    const target = { maiaHome: home, profile: "dev-alpha-0a1b2c" };
    writeNodePortRange(target, RANGE);
    const own = join(home, "profiles", target.profile, "config.toml");
    assert.equal(readFileSync(own, "utf8"), `${shared}\n[node]\n${LINE}\n`);
    assert.equal(statSync(own).mode & 0o777, 0o600);
    assert.equal(
      statSync(join(home, "profiles", target.profile)).mode & 0o777,
      0o700,
    );
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      shared,
      "the home's file is left alone",
    );
    assert.deepEqual(
      readdirSync(join(home, "profiles", target.profile)),
      ["config.toml"],
      "no draft is left behind",
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a named profile in a home without a file starts empty", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const fresh = {
      maiaHome: join(root, "fresh-home"),
      profile: "dev-beta-0a1b2c",
    };
    writeNodePortRange(fresh, RANGE);
    assert.equal(
      readFileSync(
        join(fresh.maiaHome, "profiles", fresh.profile, "config.toml"),
        "utf8",
      ),
      `[node]\n${LINE}\n`,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("a profile's existing file is never replaced, valid or not, and the default profile gets none", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    const target = { maiaHome: home, profile: "dev" };
    const own = join(home, "profiles", "dev", "config.toml");
    mkdirSync(join(home, "profiles", "dev"), { recursive: true });
    writeFileSync(join(home, "config.toml"), '[log]\nlevel = "warn"\n');
    writeFileSync(own, "not toml [");
    assert.equal(ensureProfileConfig(target), own);
    assert.equal(
      readFileSync(own, "utf8"),
      "not toml [",
      "an invalid file stays for the Node to report",
    );
    writeFileSync(own, '[log]\nlevel = "error"\n');
    ensureProfileConfig(target);
    assert.equal(readFileSync(own, "utf8"), '[log]\nlevel = "error"\n');
    assert.equal(
      ensureProfileConfig({ maiaHome: home, profile: "default" }),
      join(home, "config.toml"),
    );
    assert.deepEqual(readdirSync(join(home, "profiles")), ["dev"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

const WRITER = fileURLToPath(new URL("node-config.mjs", import.meta.url));

/** A Node program that sets `port_range` in a profile of `home`. @param {string} home @param {string} [profile] */
const setRangeIn = (home, profile = "default") =>
  `import { writeNodePortRange } from ${JSON.stringify(WRITER)};
writeNodePortRange({ maiaHome: ${JSON.stringify(home)}, profile: ${JSON.stringify(profile)} }, ${JSON.stringify(RANGE)});`;

/** Whether `prlimit` can run a command under a file size limit here (util-linux). */
const hasPrlimit = spawnSync("prlimit", ["--version"]).status === 0;

void test(
  "a write that fails partway leaves the file's every byte and no draft",
  {
    skip: hasPrlimit ? false : "needs prlimit",
  },
  () => {
    const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
    try {
      const home = join(root, "maia-home");
      mkdirSync(home, { mode: 0o700 });
      const path = join(home, "config.toml");
      const settings = `[runtime]\nroot = "/srv/project"\n# ${"x".repeat(4096)}\n`;
      writeFileSync(path, settings, { mode: 0o600 });
      assertFailsUnderLimit(home);
      assert.equal(readFileSync(path, "utf8"), settings);
      assert.deepEqual(readdirSync(home), ["config.toml"]);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  },
);

/** Sets the range in `home`'s `profile` under a 1 KiB file size limit, with SIGXFSZ ignored, and checks it fails with EFBIG. @param {string} home @param {string} [profile] */
const assertFailsUnderLimit = (home, profile) => {
  const failed = spawnSync(
    "prlimit",
    [
      "--fsize=1024",
      process.execPath,
      "--input-type=module",
      "-e",
      `process.on("SIGXFSZ", () => {});\n${setRangeIn(home, profile)}`,
    ],
    { encoding: "utf8" },
  );
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /EFBIG/u);
};

void test(
  "a new named profile gets no part of a file from a failed write, and keeps its copy's every byte after one",
  {
    skip: hasPrlimit ? false : "needs prlimit",
  },
  () => {
    const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
    try {
      const home = join(root, "maia-home");
      mkdirSync(home, { mode: 0o700 });
      const shared = `[runtime]\nroot = "/srv/project"\n# ${"x".repeat(4096)}\n`;
      writeFileSync(join(home, "config.toml"), shared);
      const target = { maiaHome: home, profile: "dev-alpha-0a1b2c" };
      const folder = join(home, "profiles", target.profile);
      assertFailsUnderLimit(home, target.profile);
      assert.deepEqual(readdirSync(folder), [], "no part of a copy");
      const own = ensureProfileConfig(target);
      assertFailsUnderLimit(home, target.profile);
      assert.equal(readFileSync(own, "utf8"), shared);
      assert.deepEqual(readdirSync(folder), ["config.toml"]);
      assert.equal(readFileSync(join(home, "config.toml"), "utf8"), shared);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  },
);

/** Runs `check` on a Maia home under a fresh folder, then removes the folder. @param {(home: string) => void} check */
const inHome = (check) => {
  const root = mkdtempSync(join(tmpdir(), "maia-node-config-"));
  try {
    const home = join(root, "maia-home");
    mkdirSync(home, { mode: 0o700 });
    check(home);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const KEY = "[node]\nmax_load_per_cpu = 1\n";

void test("a write through a link keeps the link and the file's mode", () => {
  inHome((home) => {
    writeFileSync(join(home, "actual.toml"), KEY);
    chmodSync(join(home, "actual.toml"), 0o640);
    symlinkSync("actual.toml", join(home, "config.toml"));
    writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    assert.ok(lstatSync(join(home, "config.toml")).isSymbolicLink());
    assert.equal(
      readFileSync(join(home, "actual.toml"), "utf8"),
      `[node]\n${LINE}\nmax_load_per_cpu = 1\n`,
    );
    assert.equal(statSync(join(home, "actual.toml")).mode & 0o777, 0o640);
    assert.deepEqual(readdirSync(home).sort(), ["actual.toml", "config.toml"]);
  });
});

void test("a link to a missing file is refused and stays a link", () => {
  inHome((home) => {
    symlinkSync("settings.toml", join(home, "config.toml"));
    assert.throws(() => {
      writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    }, /links to a missing file/u);
    assert.ok(lstatSync(join(home, "config.toml")).isSymbolicLink());
    assert.deepEqual(readdirSync(home), ["config.toml"]);
  });
});

void test("a file with a second name is refused, and both names keep its bytes", () => {
  inHome((home) => {
    writeFileSync(join(home, "config.toml"), KEY);
    linkSync(join(home, "config.toml"), join(home, "alias.toml"));
    assert.throws(() => {
      writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    }, /more than one name/u);
    assert.equal(statSync(join(home, "config.toml")).nlink, 2);
    assert.equal(readFileSync(join(home, "alias.toml"), "utf8"), KEY);
  });
});

void test(
  "a file the user cannot write is refused and keeps its bytes",
  { skip: process.getuid?.() === 0 ? "root writes any file" : false },
  () => {
    inHome((home) => {
      writeFileSync(join(home, "config.toml"), KEY, { mode: 0o400 });
      assert.throws(
        () => {
          writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
        },
        { code: "EACCES" },
      );
      assert.equal(readFileSync(join(home, "config.toml"), "utf8"), KEY);
      assert.deepEqual(readdirSync(home), ["config.toml"]);
    });
  },
);

/** Whether `mkfifo` can make a named pipe here. */
const hasMkfifo = spawnSync("mkfifo", ["--version"]).status === 0;

/** Sets the range in `home`'s `profile` in a child that cannot hang the test: a writer that opened a FIFO would wait for a peer that never comes. @param {string} home @param {string} [profile] */
const setRangeBounded = (home, profile) =>
  spawnSync(
    process.execPath,
    ["--input-type=module", "-e", setRangeIn(home, profile)],
    { encoding: "utf8", timeout: 10_000 },
  );

void test(
  "a FIFO at the file's name or at the home's file is refused and left as it is",
  { skip: hasMkfifo ? false : "needs mkfifo" },
  () => {
    inHome((home) => {
      const path = join(home, "config.toml");
      assert.equal(spawnSync("mkfifo", [path]).status, 0);
      const own = setRangeBounded(home);
      assert.match(own.stderr, /is not a regular file/u);
      assert.ok(lstatSync(path).isFIFO());
      const named = setRangeBounded(home, "dev-alpha-0a1b2c");
      assert.match(named.stderr, /is not a regular file/u);
      assert.ok(lstatSync(path).isFIFO());
      assert.deepEqual(
        readdirSync(home),
        ["config.toml"],
        "no profile folder, copy or draft",
      );
    });
  },
);

void test("bytes that are not UTF-8 are copied exactly and never edited", () => {
  inHome((home) => {
    const bytes = Buffer.from("2320ff0a", "hex");
    writeFileSync(join(home, "config.toml"), bytes);
    const target = { maiaHome: home, profile: "dev-alpha-0a1b2c" };
    assert.throws(() => {
      writeNodePortRange(target, RANGE);
    }, /is not valid UTF-8/u);
    assert.deepEqual(readFileSync(ensureProfileConfig(target)), bytes);
    assert.throws(() => {
      writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    }, /is not valid UTF-8/u);
    assert.deepEqual(readFileSync(join(home, "config.toml")), bytes);
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "profiles"]);
  });
});

void test("a write through a chain of links edits the file the system reads", () => {
  inHome((home) => {
    mkdirSync(join(home, "nested", "child"), { recursive: true });
    symlinkSync(join("nested", "child"), join(home, "hop"));
    // Literal text: join would fold "hop/.." away before the system sees it.
    symlinkSync("hop/../settings.toml", join(home, "config.toml"));
    writeFileSync(join(home, "nested", "settings.toml"), KEY);
    writeFileSync(join(home, "settings.toml"), "# another file\n");
    writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      `[node]\n${LINE}\nmax_load_per_cpu = 1\n`,
    );
    assert.equal(
      readFileSync(join(home, "settings.toml"), "utf8"),
      "# another file\n",
    );
    assert.ok(lstatSync(join(home, "config.toml")).isSymbolicLink());
    assert.ok(lstatSync(join(home, "hop")).isSymbolicLink());
  });
});

void test("a home file that cannot be read is refused before a profile is made", () => {
  inHome((home) => {
    symlinkSync(join("saved", "settings.toml"), join(home, "config.toml"));
    const target = { maiaHome: home, profile: "dev-alpha-0a1b2c" };
    assert.throws(() => {
      writeNodePortRange(target, RANGE);
    }, /links to a missing file/u);
    assert.deepEqual(readdirSync(home), ["config.toml"]);
    if (process.getuid?.() === 0) return;
    mkdirSync(join(home, "saved"));
    writeFileSync(join(home, "saved", "settings.toml"), KEY);
    chmodSync(join(home, "saved"), 0o000);
    try {
      assert.throws(
        () => {
          writeNodePortRange(target, RANGE);
        },
        { code: "EACCES" },
      );
    } finally {
      chmodSync(join(home, "saved"), 0o700);
    }
    assert.deepEqual(readdirSync(home).sort(), ["config.toml", "saved"]);
    assert.equal(
      readFileSync(join(home, "saved", "settings.toml"), "utf8"),
      KEY,
    );
  });
});

void test("a byte order mark stays through an edit", () => {
  inHome((home) => {
    writeFileSync(join(home, "config.toml"), `\uFEFF${KEY}`);
    writeNodePortRange({ maiaHome: home, profile: "default" }, RANGE);
    assert.equal(
      readFileSync(join(home, "config.toml"), "utf8"),
      `\uFEFF[node]\n${LINE}\nmax_load_per_cpu = 1\n`,
    );
  });
});
