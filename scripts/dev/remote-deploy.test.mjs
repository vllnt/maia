import assert from "node:assert/strict";
import console from "node:console";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { runIsolatedGit } from "../lib/process.mjs";

import {
  deploy,
  parseDeployArguments,
  remoteDirectoryWord,
  remoteScript,
  trackedFiles,
} from "./remote-deploy.mjs";

void test("accepts SSH hosts and remote directories but not options or escapes", () => {
  assert.deepEqual(parseDeployArguments(["dev@box.example"]), {
    directory: "maia-dev",
    dryRun: false,
    host: "dev@box.example",
  });
  assert.deepEqual(
    parseDeployArguments(["box", "--dir", "~/work/maia", "--dry-run"]),
    { directory: "~/work/maia", dryRun: true, host: "box" },
  );
  [
    [],
    ["-oProxyCommand=sh"],
    ["box", "--dir"],
    ["box", "--other", "x"],
    ["box with space"],
  ].forEach((arguments_) => {
    assert.throws(() => parseDeployArguments(arguments_), /Usage/u);
  });
  ["../up", "a/../b", "$(id)", "-rf"].forEach((directory) => {
    assert.throws(
      () => parseDeployArguments(["box", "--dir", directory]),
      /Invalid remote directory/u,
    );
  });
});

const revision = "0123456789abcdef0123456789abcdef01234567";

void test("quotes the release, revision and directory in the host script", () => {
  const script = remoteScript({
    directory: "~/maia's",
    nodeVersion: "24.19.0",
    pnpmVersion: "11.20.0",
    release: "r1",
    revision,
  });
  assert.match(script, /^base="\$HOME"\/'maia'\\''s'$/mu);
  assert.match(script, /^release='r1'$/mu);
  assert.match(
    script,
    new RegExp(`^GITHUB_SHA='${revision}' pnpm exec turbo`, "mu"),
  );
  assert.ok(
    script.indexOf("pnpm_version") < script.indexOf("tar -xzf"),
    "the toolchain check runs before unpacking",
  );
});

void test("resolves remote directories from the home and needs a full revision", () => {
  assert.equal(remoteDirectoryWord("maia-dev"), `"$HOME"/'maia-dev'`);
  assert.equal(remoteDirectoryWord("/srv/maia"), "'/srv/maia'");
  assert.throws(
    () =>
      remoteScript({
        directory: "d",
        nodeVersion: "1",
        pnpmVersion: "1",
        release: "r",
        revision: "HEAD",
      }),
    /full commit hash/u,
  );
});

/**
 * A committed checkout with one deleted tracked file and one untracked file.
 * @param {string} root
 */
const initializeCheckout = (root) => {
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      engines: { node: "24.19.0" },
      packageManager: "pnpm@11.20.0",
    }),
  );
  writeFileSync(join(root, "src", "kept.txt"), "kept\n");
  writeFileSync(join(root, "deleted.txt"), "deleted\n");
  [
    ["init", "--quiet"],
    ["config", "user.email", "tooling-test@example.invalid"],
    ["config", "user.name", "Maia tooling test"],
    ["add", "--all"],
    ["commit", "--quiet", "--message", "fixture"],
  ].forEach((arguments_) => {
    runIsolatedGit({ arguments: arguments_, cwd: root });
  });
  rmSync(join(root, "deleted.txt"));
  writeFileSync(join(root, "untracked.txt"), "untracked\n");
};

/** A fixture checkout plus fake ssh, node and pnpm that run the host side locally. */
const createFixture = () => {
  const sandbox = mkdtempSync(join(tmpdir(), "maia-remote-deploy-"));
  const root = join(sandbox, "checkout");
  const bin = join(sandbox, "bin");
  initializeCheckout(root);
  mkdirSync(bin);
  const tools = {
    node: "#!/bin/sh\necho v24.19.0\n",
    pnpm: `#!/bin/sh\n[ "$1" = --version ] && { echo 11.20.0; exit 0; }\necho "$*" >> ${JSON.stringify(join(sandbox, "pnpm.log"))}\n`,
    ssh: '#!/bin/sh\n[ "$1" = -- ] || exit 2\nshift 2\nexec sh -c "$1"\n',
  };
  Object.entries(tools).forEach(([name, body]) => {
    writeFileSync(join(bin, name), body);
    chmodSync(join(bin, name), 0o755);
  });
  return { bin, root, sandbox };
};

/**
 * @param {Readonly<{ bin: string; root: string; sandbox: string }>} fixture
 * @param {string} release
 */
const deployRelease = ({ bin, root, sandbox }, release) => {
  writeFileSync(join(root, "src", "kept.txt"), `${release}\n`);
  return deploy({
    environment: {
      ...process.env,
      ["PATH"]: `${bin}${delimiter}${process.env.PATH ?? ""}`,
    },
    options: {
      directory: join(sandbox, "host", "maia-dev"),
      dryRun: false,
      host: "box",
    },
    release,
    root,
  });
};

/** @param {string} sandbox */
const assertHostLayout = (sandbox) => {
  const directory = join(sandbox, "host", "maia-dev");
  const current = join(directory, "current");
  assert.equal(readlinkSync(current), "releases/r4");
  assert.equal(readFileSync(join(current, "src", "kept.txt"), "utf8"), "r4\n");
  assert.equal(existsSync(join(current, "untracked.txt")), false);
  assert.deepEqual(readdirSync(join(directory, "releases")).toSorted(), [
    "r2",
    "r3",
    "r4",
  ]);
  assert.match(
    readFileSync(join(sandbox, "pnpm.log"), "utf8"),
    /^install --frozen-lockfile --ignore-scripts\nexec turbo run build --filter=@maiaos\/node --filter=@maiaos\/cli/u,
  );
};

void test("stops before unpacking when the host lacks the pinned Node", async (context) => {
  context.mock.method(console, "error", (/** @type {string} */ message) => {
    assert.equal(typeof message, "string");
  });
  const fixture = createFixture();
  try {
    writeFileSync(join(fixture.bin, "node"), "#!/bin/sh\necho v20.0.0\n");
    await assert.rejects(
      deployRelease(fixture, "r1"),
      /remote build on box failed \(exit 69\)/u,
    );
    assert.equal(
      existsSync(join(fixture.sandbox, "host", "maia-dev", "releases")),
      false,
    );
  } finally {
    rmSync(fixture.sandbox, { force: true, recursive: true });
  }
});

void test("ships tracked files to a fresh release, builds it and keeps three", async (context) => {
  /** @type {Array<string>} */
  const messages = [];
  context.mock.method(console, "info", (/** @type {string} */ message) => {
    messages.push(message);
  });
  const fixture = createFixture();
  try {
    assert.deepEqual(trackedFiles(fixture.root).toSorted(), [
      "package.json",
      "src/kept.txt",
    ]);
    await deployRelease(fixture, "r1");
    await deployRelease(fixture, "r2");
    await deployRelease(fixture, "r3");
    await deployRelease(fixture, "r4");
    assertHostLayout(fixture.sandbox);
    assert.match(messages.join("\n"), /--profile dev-remote/u);
  } finally {
    rmSync(fixture.sandbox, { force: true, recursive: true });
  }
});
