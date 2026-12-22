import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import { runCli } from "../../cli/index.js";
import type { CliIo } from "../../command-line/index.js";

import { shellIntegrationScript } from "./shell-integration.js";

const captureIo = () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      stderr.push(text);
    },
    stdout: (text) => {
      stdout.push(text);
    },
  };
  return { io, stderr, stdout };
};

const ESC = "\u001B";
const BEL = "\u0007";

const extractOsc = (text: string): readonly string[] =>
  [...text.matchAll(new RegExp(`${ESC}\\]([^${BEL}${ESC}]+)${BEL}`, "gu"))].map(
    (match) => match[1] ?? "",
  );

const commandExists = (bin: string): boolean =>
  spawnSync("which", [bin], { encoding: "utf8" }).status === 0;

void test("snapshots bash, zsh and fish opt-in shell integration snippets without rc writes or top-level returns", () => {
  const bash = shellIntegrationScript("bash");
  assert.match(
    bash,
    /^# Maia terminal shell integration \(bash >= 5\.1\)\. Source explicitly to opt in\./u,
  );
  assert.match(bash, /^if \[\[ \$- == \*i\* /mu);
  assert.equal(bash.includes("|| return 0"), false);
  assert.match(bash, /MAIA_TERMINAL_PANE:-/u);
  assert.match(bash, /BASH_VERSINFO\[0\] > 5/u);
  assert.match(bash, /__MAIA_SHELL_INTEGRATION_BASH/u);
  assert.match(bash, /PROMPT_COMMAND=/u);
  assert.match(bash, /PS1=/u);
  assert.match(bash, /PS0=/u);
  assert.equal(bash.includes(".bashrc"), false);

  const zsh = shellIntegrationScript("zsh");
  assert.match(
    zsh,
    /^# Maia terminal shell integration \(zsh\)\. Source explicitly to opt in\./u,
  );
  assert.match(zsh, /^if \[\[ -o interactive /mu);
  assert.equal(zsh.includes("|| return 0"), false);
  assert.match(zsh, /MAIA_TERMINAL_PANE:-/u);
  assert.match(zsh, /__MAIA_SHELL_INTEGRATION_ZSH/u);
  assert.match(zsh, /precmd_functions=/u);
  assert.match(zsh, /preexec_functions=/u);
  assert.match(zsh, /PROMPT=/u);
  assert.equal(zsh.includes(".zshrc"), false);

  const fish = shellIntegrationScript("fish");
  assert.match(
    fish,
    /^# Maia terminal shell integration \(fish\)\. Source explicitly to opt in\./u,
  );
  assert.match(fish, /^if status is-interactive; and test /mu);
  assert.equal(fish.includes("or return 0"), false);
  assert.match(fish, /MAIA_TERMINAL_PANE/u);
  assert.match(fish, /__MAIA_SHELL_INTEGRATION_FISH/u);
  assert.match(fish, /--on-event fish_preexec/u);
  assert.match(fish, /--on-event fish_postexec/u);
  assert.match(fish, /functions -c fish_prompt __maia_orig_fish_prompt/u);
  assert.equal(fish.includes("config.fish"), false);
});

void test("CLI prints only the selected snippet locally and rejects bad shells, prototype keys, extra args and --json", async () => {
  const io = captureIo();
  const code = await Effect.runPromise(
    runCli(["terminal", "shell-integration", "bash"], "0.0.0", io.io),
  );
  assert.equal(code, 0);
  assert.equal(io.stdout.join(""), shellIntegrationScript("bash"));
  assert.deepEqual(io.stderr, []);

  await Promise.all(
    [
      ["terminal", "shell-integration"],
      ["terminal", "shell-integration", "pwsh"],
      ["terminal", "shell-integration", "toString"],
      ["terminal", "shell-integration", "constructor"],
      ["terminal", "shell-integration", "__proto__"],
      ["terminal", "shell-integration", "bash", "extra"],
      ["--json", "terminal", "shell-integration", "zsh"],
    ].map(async (bad) => {
      const errorIo = captureIo();
      const exit = await Effect.runPromise(runCli(bad, "0.0.0", errorIo.io));
      assert.equal(exit, 64, `expected exit 64 for ${bad.join(" ")}`);
      assert.equal(errorIo.stdout.join(""), "");
    }),
  );
});

void test("exercises eval in bash with and without MAIA_TERMINAL_PANE=1, trailing rc commands, double eval and prompt loop", () => {
  assert.equal(
    spawnSync("bash", ["-n"], {
      encoding: "utf8",
      input: shellIntegrationScript("bash"),
    }).status,
    0,
  );

  const root = mkdtempSync(join(tmpdir(), "maia-shell-bash-"));
  const home = join(root, "home");
  const snippetPath = join(root, "maia-hooks.bash");
  const rcNoPanePath = join(root, "no-pane.bashrc");
  const rcPanePath = join(root, "pane.bashrc");
  const workDirectory = join(home, "dir with spaces", "caf\u00E9");
  mkdirSync(workDirectory, { recursive: true });
  writeFileSync(snippetPath, shellIntegrationScript("bash"), "utf8");
  const evalLine = `eval "$(cat ${JSON.stringify(snippetPath)})"`;

  writeFileSync(
    rcNoPanePath,
    [
      `unset MAIA_TERMINAL_PANE`,
      evalLine,
      `printf 'AFTER_EVAL_NO_PANE=%d\\n' "$?"`,
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    rcPanePath,
    [
      `export MAIA_TERMINAL_PANE=1`,
      `PS1='CUSTOM> '`,
      `existing_hook() { printf 'HOOK_STATUS=%d\\n' "$?"; }`,
      `PROMPT_COMMAND=(existing_hook)`,
      evalLine,
      evalLine,
      `printf 'AFTER_DOUBLE_EVAL=%d\\n' "$?"`,
    ].join("\n"),
    "utf8",
  );
  try {
    const baseEnvironment = {
      ["HISTFILE"]: "/dev/null",
      ["HOME"]: home,
      ["LANG"]: "C.UTF-8",
      ["PATH"]: process.env.PATH ?? "",
    };

    const noPane = spawnSync(
      "bash",
      ["-c", `bash --rcfile ${JSON.stringify(rcNoPanePath)} -i 2>&1`],
      {
        encoding: "utf8",
        env: baseEnvironment,
        input: `${evalLine}; printf 'INTERACTIVE_EVAL_EXIT=%d\\n' "$?"\nexit 0\n`,
      },
    );
    const noPaneOut = `${noPane.stdout}${noPane.stderr}`;
    assert.match(noPaneOut, /AFTER_EVAL_NO_PANE=0/u);
    assert.match(noPaneOut, /INTERACTIVE_EVAL_EXIT=0/u);
    assert.deepEqual(extractOsc(noPaneOut), []);

    const run = spawnSync(
      "bash",
      ["-c", `bash --rcfile ${JSON.stringify(rcPanePath)} -i 2>&1`],
      {
        encoding: "utf8",
        env: baseEnvironment,
        input: `cd ${JSON.stringify(workDirectory)}\ntrue\n(exit 42)\nexit 0\n`,
      },
    );
    const combined = `${run.stdout}${run.stderr}`;
    assert.match(combined, /AFTER_DOUBLE_EVAL=0/u);
    const osc = extractOsc(combined);
    const expectedUri = `7;file://${home}/dir%20with%20spaces/caf%C3%A9`;
    assert.ok(
      osc.includes(expectedUri),
      `missing OSC 7 ${expectedUri} in ${JSON.stringify(osc)}`,
    );
    const markers = osc.filter((entry) => entry.startsWith("133;"));
    const seq = markers.join(",");
    assert.ok(
      seq.includes(
        "133;A,133;B,133;C,133;D;0,133;A,133;B,133;C,133;D;42,133;A,133;B",
      ),
      `unexpected OSC 133 order: ${seq}`,
    );
    assert.match(combined, /HOOK_STATUS=42/u);
    assert.match(combined, /CUSTOM> /u);
    assert.deepEqual(readdirSync(home), ["dir with spaces"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

if (commandExists("zsh")) {
  void test("exercises zsh syntax and prompt loop when zsh is installed", () => {
    assert.equal(
      spawnSync("zsh", ["-n"], {
        encoding: "utf8",
        input: shellIntegrationScript("zsh"),
      }).status,
      0,
    );
  });
}

if (commandExists("fish")) {
  void test("exercises fish syntax when fish is installed", () => {
    assert.equal(
      spawnSync("fish", ["-n"], {
        encoding: "utf8",
        input: shellIntegrationScript("fish"),
      }).status,
      0,
    );
  });
}
