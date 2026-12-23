import console from "node:console";
import { constants, existsSync, lstatSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

import {
  describeHooksPath,
  inspectHooksPath,
} from "../../hooks/hook/install.mjs";
import { runCommand } from "../../lib/process.mjs";
import {
  cliPathAdvice,
  defaultCliBinDirectory,
  isDevelopmentShim,
} from "../cli-launcher.mjs";
import {
  expectedPnpmVersion,
  installedPnpmVersion,
  isDirectRun,
  readDesktopRustToolchain,
  readManifest,
  repositoryRoot,
  supportsNodeVersion,
} from "../environment.mjs";
import { checkoutPorts, isolationPath, readIsolation } from "../isolation.mjs";

/**
 * An `advisory` check that does not pass prints WARN and leaves the exit code
 * alone.
 * @typedef {Readonly<{
 *   advisory: boolean;
 *   detail: string;
 *   fix: string;
 *   name: string;
 *   passed: boolean;
 * }>} CheckResult
 */

/**
 * @typedef {Readonly<{
 *   channel: string;
 *   components: ReadonlyArray<string>;
 *   profile: string;
 * }>} DesktopRustToolchain
 */

/** @param {Readonly<{ advisory?: boolean; detail?: string; fix: string; name: string; passed: boolean }>} value */
const check = ({ advisory = false, detail = "", fix, name, passed }) => ({
  advisory,
  detail,
  fix,
  name,
  passed,
});

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const gitValue = (root, arguments_) =>
  runCommand({ arguments: arguments_, command: "git", cwd: root });

/** @param {Readonly<{ arguments?: ReadonlyArray<string>; command: string; cwd: string }>} options */
const optionalCommand = ({
  arguments: commandArguments = [],
  command,
  cwd,
}) => {
  try {
    return runCommand({ arguments: commandArguments, command, cwd });
  } catch {
    return { status: 1, stderr: "", stdout: "" };
  }
};

/** @param {string} root */
const checkRepository = (root) => {
  const result = gitValue(root, ["rev-parse", "--show-toplevel"]);
  const actual = result.stdout.trim();
  return check({
    detail: actual,
    fix: "Run this command from a Maia OS worktree.",
    name: "repository root",
    passed: result.status === 0 && resolve(actual) === resolve(root),
  });
};

/** @param {string} root @returns {ReadonlyArray<CheckResult>} */
const checkToolchain = (root) => {
  const manifest = readManifest(root);
  const expected = expectedPnpmVersion(manifest);
  const actual = installedPnpmVersion(root);
  return [
    check({
      detail: process.versions.node,
      fix: `Install Node ${manifest.engines.node}; .node-version is the CI reference.`,
      name: "Node.js",
      passed: supportsNodeVersion(process.versions.node),
    }),
    check({
      detail: actual,
      fix: `Install pnpm ${expected} exactly.`,
      name: "pnpm",
      passed: actual === expected,
    }),
    check({
      detail: dirname(process.execPath),
      fix: "Put an official Node install (nodejs.org, nvm, fnm) first on PATH; pnpm's Node runtime has no npm, and the T0 package-inventory tests use the npm beside Node.",
      name: "npm beside Node",
      passed: existsSync(join(dirname(process.execPath), "npm")),
    }),
  ];
};

/** @param {string} output @param {string} channel */
const hasRustToolchain = (output, channel) =>
  output
    .split("\n")
    .some(
      (line) =>
        line === channel ||
        line.startsWith(`${channel}-`) ||
        line.startsWith(`${channel} `),
    );

/** @param {string} output @returns {Set<string>} */
const rustComponentNames = (output) =>
  new Set(
    output
      .split("\n")
      .map((line) => line.split("-", 1)[0] ?? "")
      .filter((value) => value.length > 0),
  );

/** @param {string} root @param {string} channel @param {boolean} installed */
const rustComponentResult = (root, channel, installed) =>
  installed
    ? optionalCommand({
        arguments: ["component", "list", "--toolchain", channel, "--installed"],
        command: "rustup",
        cwd: root,
      })
    : { status: 1, stderr: "", stdout: "" };

/** @param {string} root @param {DesktopRustToolchain} expected */
const desktopRustupState = (root, expected) => {
  const rustup = optionalCommand({
    arguments: ["--version"],
    command: "rustup",
    cwd: root,
  });
  const toolchains =
    rustup.status === 0
      ? optionalCommand({
          arguments: ["toolchain", "list"],
          command: "rustup",
          cwd: root,
        })
      : { status: 1, stderr: "", stdout: "" };
  const installed = hasRustToolchain(toolchains.stdout, expected.channel);
  const componentResult = rustComponentResult(
    root,
    expected.channel,
    installed,
  );
  const installedComponents = rustComponentNames(componentResult.stdout);
  return { componentResult, installed, installedComponents, rustup };
};

/** @param {string} root @returns {ReadonlyArray<CheckResult>} */
const checkDesktopToolchain = (root) => {
  const expected = readDesktopRustToolchain(root);
  const { componentResult, installed, installedComponents, rustup } =
    desktopRustupState(root, expected);
  return [
    check({
      detail: rustup.stdout.trim(),
      fix: "Install rustup from https://rustup.rs, then run pnpm dev:setup.",
      name: "rustup",
      passed: rustup.status === 0,
    }),
    check({
      detail: expected.channel,
      fix: "Run pnpm dev:setup to install the pinned Desktop Rust toolchain.",
      name: "Desktop Rust toolchain",
      passed: installed,
    }),
    check({
      detail: expected.components.join(", "),
      fix: "Run pnpm dev:setup to install the pinned Rust components.",
      name: "Desktop Rust components",
      passed:
        installed &&
        componentResult.status === 0 &&
        expected.components.every((component) =>
          installedComponents.has(component),
        ),
    }),
  ];
};

/** @param {string} root @returns {CheckResult} */
const checkMaiaCliPath = (root) => {
  const result = optionalCommand({
    arguments: ["-c", "command -v maia"],
    command: "sh",
    cwd: root,
  });
  const path = result.stdout.trim();
  const ours = path.length > 0 && isDevelopmentShim(path);
  const installed = join(defaultCliBinDirectory(), "maia");
  const pathAdvice = isDevelopmentShim(installed)
    ? cliPathAdvice({
        binDirectory: defaultCliBinDirectory(),
        pathValue: process.env.PATH,
      })
    : undefined;
  return check({
    detail: path,
    fix:
      pathAdvice ??
      "Run pnpm dev:cli to install ~/.local/bin/maia for this repository.",
    name: "Maia CLI on PATH",
    passed: ours,
  });
};

/** @param {string} root @returns {CheckResult} */
const checkMacDesktopPlatform = (root) => {
  const result = optionalCommand({
    arguments: ["-p"],
    command: "xcode-select",
    cwd: root,
  });
  return check({
    detail: result.stdout.trim(),
    fix: "Run xcode-select --install to install the macOS command-line tools.",
    name: "macOS Desktop build tools",
    passed: result.status === 0,
  });
};

/** @param {string} root @returns {CheckResult} */
const checkLinuxDesktopPlatform = (root) => {
  const packages = ["webkit2gtk-4.1", "openssl"];
  const missing = packages.filter(
    (packageName) =>
      optionalCommand({
        arguments: ["--exists", packageName],
        command: "pkg-config",
        cwd: root,
      }).status !== 0,
  );
  return check({
    detail: missing.join(", "),
    fix: "Install the Linux packages listed in docs/contributing/development.mdx#troubleshooting.",
    name: "Linux Desktop system libraries",
    passed: missing.length === 0,
  });
};

/** @param {string} root @returns {ReadonlyArray<CheckResult>} */
const checkDesktopPlatform = (root) => {
  if (process.platform === "darwin") return [checkMacDesktopPlatform(root)];
  if (process.platform === "linux") {
    return [checkLinuxDesktopPlatform(root)];
  }
  return [];
};

/** @param {string} root @returns {ReadonlyArray<CheckResult>} */
const checkHooks = (root) => {
  const hooks = inspectHooksPath({ root });
  const hookNames = ["commit-msg", "pre-commit", "pre-push"];
  const executable = hookNames.every((name) => {
    const path = resolve(root, ".githooks", name);
    return existsSync(path) && (statSync(path).mode & constants.S_IXUSR) !== 0;
  });
  return [
    check({
      detail: describeHooksPath(hooks),
      fix: "Run pnpm dev:setup to set this clone's core.hooksPath to .githooks.",
      name: "repository-local hooks path",
      passed: hooks.kind === "repository",
    }),
    check({
      fix: `Restore executable mode: chmod +x ${hookNames.map((name) => `.githooks/${name}`).join(" ")}`,
      name: "hook executability",
      passed: process.platform === "win32" || executable,
    }),
  ];
};

/**
 * A Git configuration value for the repository at `root`, or "" when unset.
 * @param {Readonly<{ isolatedGit: boolean; root: string }>} where
 * @param {ReadonlyArray<string>} arguments_
 */
const configValue = ({ isolatedGit, root }, arguments_) => {
  const result = runCommand({
    arguments: ["config", "--get", ...arguments_],
    command: "git",
    cwd: root,
    isolatedGit,
  });
  return result.status === 0 ? result.stdout.trim() : "";
};

/**
 * The repository refuses unsigned pushes (D-135), so a clone that does not
 * sign learns it at its first push. SSH signing needs a key from
 * `user.signingkey` or `gpg.ssh.defaultKeyCommand`; GPG and X.509 pick one
 * on their own.
 * @param {Readonly<{ isolatedGit?: boolean; root: string }>} input
 * @returns {CheckResult}
 */
export const checkCommitSigning = ({ isolatedGit = false, root }) => {
  const config = (/** @type {ReadonlyArray<string>} */ arguments_) =>
    configValue({ isolatedGit, root }, arguments_);
  const hasSshKey = ["user.signingkey", "gpg.ssh.defaultKeyCommand"].some(
    (name) => config([name]) !== "",
  );
  const missing = [
    ...(config(["--type=bool", "commit.gpgsign"]) === "true"
      ? []
      : ["commit.gpgsign is not true"]),
    ...(config(["gpg.format"]) === "ssh" && !hasSshKey
      ? [
          "gpg.format is ssh but no user.signingkey or gpg.ssh.defaultKeyCommand",
        ]
      : []),
  ];
  return check({
    advisory: true,
    detail: missing.join(", "),
    fix: "Every commit must be signed. Run git config commit.gpgsign true, and set a key: git config user.signingkey <key> (for an SSH key also git config gpg.format ssh). Add --global to cover every clone.",
    name: "commit signing",
    passed: missing.length === 0,
  });
};

/** @param {string} root */
const checkGeneratedPaths = (root) => {
  const paths = [
    ".artifacts/doctor",
    ".cache/doctor",
    ".test-dist/doctor",
    "apps/desktop/src-tauri/gen/doctor",
    "apps/desktop/src-tauri/target/doctor",
  ];
  const ignored = paths.every(
    (path) =>
      gitValue(root, ["check-ignore", "--quiet", "--no-index", path]).status ===
      0,
  );
  return check({
    fix: "Restore the generated-path entries in .gitignore.",
    name: "worktree-local generated paths",
    passed: ignored,
  });
};

/** @param {string} root @returns {CheckResult} */
const checkIsolation = (root) => {
  try {
    const isolation = readIsolation(root);
    const ports = checkoutPorts(root);
    const unrecorded =
      isolationPath(root) === undefined
        ? "none; your real ~/.maia applies"
        : "none yet; the first pnpm maia, dev:node or dev:desktop writes it";
    return check({
      detail: `${
        isolation === undefined
          ? unrecorded
          : `profile ${isolation.profile}, MAIA_HOME ${isolation.maiaHome}`
      }; ports ${String(ports.first)}-${String(ports.last)}`,
      fix: "",
      name: "dev worktree isolation",
      passed: true,
    });
  } catch (error) {
    return check({
      detail: error instanceof Error ? error.message : String(error),
      fix: "Recreate this worktree with pnpm dev:worktree.",
      name: "dev worktree isolation",
      passed: false,
    });
  }
};

/**
 * A checkout another tool made keeps a private Turborepo cache, so it builds
 * again what other worktrees already built.
 * @param {string} root
 * @returns {CheckResult}
 */
export const checkSharedCache = (root) => {
  const cache = lstatSync(join(root, ".cache", "turbo"), {
    throwIfNoEntry: false,
  });
  return check({
    advisory: true,
    detail: cache === undefined ? "no .cache/turbo yet" : "",
    fix: "Run pnpm dev:worktree adopt in this checkout (docs/contributing/development.mdx#a-worktree-another-tool-made).",
    name: "shared Turborepo cache",
    passed: cache?.isSymbolicLink() === true,
  });
};

/** @param {Readonly<{ root?: string }>} [options] @returns {ReadonlyArray<CheckResult>} */
export const diagnoseRepository = ({ root = repositoryRoot } = {}) => [
  checkRepository(root),
  ...checkToolchain(root),
  ...checkDesktopToolchain(root),
  ...checkDesktopPlatform(root),
  check({
    fix: "Run pnpm dev:setup to perform a frozen install.",
    name: "installed dependencies",
    passed: existsSync(resolve(root, "node_modules", ".modules.yaml")),
  }),
  ...checkHooks(root),
  checkCommitSigning({ root }),
  checkGeneratedPaths(root),
  checkMaiaCliPath(root),
  checkIsolation(root),
  checkSharedCache(root),
];

/** @param {CheckResult} result */
const label = ({ advisory, passed }) => {
  if (passed) return "PASS";
  return advisory ? "WARN" : "FAIL";
};

/** @param {ReadonlyArray<CheckResult>} results */
export const report = (results) => {
  results.forEach((result) => {
    const { detail, fix, name, passed } = result;
    const suffix = detail.length > 0 ? ` (${detail})` : "";
    console.info(`${label(result)} ${name}${suffix}`);
    if (!passed) console.error(`  ${fix}`);
  });
  return results.every(({ advisory, passed }) => passed || advisory);
};

if (isDirectRun(import.meta.url)) {
  try {
    if (!report(diagnoseRepository())) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
