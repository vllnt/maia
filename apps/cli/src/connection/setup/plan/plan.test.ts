import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";

import {
  allDone,
  both,
  codexOnly,
  CONFIRM,
  confirmed,
  digest,
  dryRun,
  fileOf,
  fixture,
  folder,
  id,
  type Item,
  left,
  PREVIEW,
  previewOf,
  printed,
  proof,
  RESUME,
  type Step,
  toCreate,
} from "./testing/setup-node.js";

test.after(() => {
  rmSync(folder, { force: true, recursive: true });
});

void test("a dry run prints each step and one digest, and writes nothing", async () => {
  const { code, run, text } = await dryRun(codexOnly);
  assert.equal(code, 0);
  assert.deepEqual(run.requests, [
    {
      method: PREVIEW,
      parameters: { commandId: "command_setup", maxConcurrentSessions: 4 },
    },
  ]);
  const plan = printed(text).result.result.plan;
  assert.match(plan?.digest ?? "", /^sha256:[a-f0-9]{64}$/u);
  assert.deepEqual(plan?.steps, [
    {
      command: "claude auth login",
      executor: "claude-code",
      state: "skipped",
      step: "use",
      text: "signed out; sign in with the CLI itself first",
    },
    {
      executor: "codex-cli",
      state: "change",
      step: "executable",
      text: "approve the installed build 0.160.0",
    },
    {
      executor: "codex-cli",
      state: "change",
      step: "account",
      text: "create account codex (system default, 4 Sessions)",
    },
  ]);
  const again = await dryRun(codexOnly);
  assert.equal(again.text, text, "one command ID, one digest");
  const listed = await dryRun(both);
  const other = printed(listed.text).result.result.plan;
  assert.notEqual(
    other?.digest,
    plan?.digest,
    "the file is part of the digest",
  );
  const human = fixture({ [PREVIEW]: toCreate });
  assert.equal(
    await human.run(["setup", "--config", codexOnly, "--dry-run", ...id]),
    0,
  );
  assert.ok(
    human.out
      .join("")
      .includes(
        `Plan ${plan?.digest ?? ""}:\n  claude-code: skipped, signed out; sign in with the CLI itself first; run 'claude auth login'\n  codex-cli: to do, approve the installed build 0.160.0\n  codex-cli: to do, create account codex (system default, 4 Sessions)\n  project: none, the working directory is not inside a Git repository\nConfirm with: maia --json setup --config <path> --dry-run | maia setup --config <path> --confirm-stdin\n`,
      ),
  );
  assert.deepEqual(human.methods(), [PREVIEW]);
});

void test("a piped plan applies by its digest, with or without the file", async () => {
  const { text } = await dryRun(codexOnly);
  const cases = [
    ["setup", "--confirm-stdin"],
    ["setup", "--config", codexOnly, "--confirm-stdin"],
  ];
  const runs = cases.map(async (argv) => {
    const apply = fixture({ [CONFIRM]: confirmed }, { stdin: text });
    assert.equal(await apply.run(argv), 0);
    assert.deepEqual(apply.requests, [
      {
        method: CONFIRM,
        parameters: {
          commandId: "command_setup",
          inputDigest: digest,
          maxConcurrentSessions: 4,
          proof,
        },
      },
    ]);
  });
  await Promise.all(runs);

  const { maxConcurrentSessions: _cap, ...uncapped } = toCreate;
  const bare = fileOf("bare", { executors: ["codex-cli"], version: 1 });
  const preview = await dryRun(bare, uncapped);
  assert.deepEqual(preview.run.requests, [
    { method: PREVIEW, parameters: { commandId: "command_setup" } },
  ]);
  const apply = fixture({ [CONFIRM]: confirmed }, { stdin: preview.text });
  assert.equal(
    await apply.run(["setup", "--config", bare, "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(apply.requests, [
    {
      method: CONFIRM,
      parameters: { commandId: "command_setup", inputDigest: digest, proof },
    },
  ]);
});

void test("a plan whose digest no longer matches is refused before any request", async () => {
  const { text } = await dryRun(codexOnly);
  const edited = printed(text);
  const [first] = edited.result.result.plan?.steps ?? [];
  if (first !== undefined)
    Object.assign(first, { state: "done" } satisfies Step);
  const plain = fixture({ [PREVIEW]: toCreate });
  await plain.run(["--json", "setup", "--dry-run", ...id]);
  const refusals: (readonly [string, readonly string[]])[] = [
    [JSON.stringify(edited), ["setup", "--confirm-stdin"]],
    [text, ["setup", "--config", both, "--confirm-stdin"]],
    [plain.out.join(""), ["setup", "--config", codexOnly, "--confirm-stdin"]],
  ];
  const runs = refusals.map(async ([stdin, argv]) => {
    const apply = fixture({ [CONFIRM]: confirmed }, { stdin });
    assert.equal(await apply.run(argv), 64);
    assert.deepEqual(apply.requests, []);
    assert.match(
      apply.errors.join(""),
      /The piped plan does not match its digest or the file; preview again/u,
    );
  });
  await Promise.all(runs);
});

void test("the Node's refusal of a changed plan names the command that resumes", async () => {
  const { text } = await dryRun(codexOnly);
  const piped = fixture({}, { stdin: text });
  assert.equal(await piped.run(["setup", "--confirm-stdin"]), 70);
  const fresh = fixture({ [PREVIEW]: toCreate });
  assert.equal(
    await fresh.run(["setup", "--config", codexOnly, "--yes", ...id]),
    70,
  );
  [piped, fresh].forEach((run) => {
    assert.match(
      run.errors.join(""),
      /maia: Stale\.\nSteps already done stay done; run 'maia setup --non-interactive --config <path> --yes' for the rest\.\n/u,
    );
  });
});

void test("--yes applies the plan, and a second run finds every step done", async () => {
  const first = fixture({ [CONFIRM]: confirmed, [PREVIEW]: toCreate });
  const argv = ["--json", "setup", "--non-interactive", "--config", codexOnly];
  assert.equal(await first.run([...argv, "--yes", ...id]), 0);
  assert.deepEqual(first.methods(), [PREVIEW, CONFIRM]);
  assert.equal(printed(first.out.join("")).ok, true);

  const second = fixture({ [PREVIEW]: allDone });
  assert.equal(await second.run([...argv, "--yes", ...id]), 0);
  assert.deepEqual(second.methods(), [PREVIEW], "no confirmation is sent");
  const steps = printed(second.out.join("")).result.result.preview?.plan.steps;
  assert.deepEqual(
    steps?.map(({ executor, state }) => [executor, state]),
    [
      ["claude-code", "skipped"],
      ["codex-cli", "done"],
      ["codex-cli", "done"],
    ],
  );
  const human = fixture({ [PREVIEW]: allDone });
  assert.equal(
    await human.run(["setup", "--config", codexOnly, "--yes", ...id]),
    0,
  );
  assert.match(human.out.join(""), /codex-cli: done, use account codex/u);
  assert.match(human.out.join(""), /Already set up\.\n$/u);
});

void test("a plan with nothing to confirm names no confirmation, and a piped one sends none", async () => {
  const text = fixture({ [PREVIEW]: allDone });
  assert.equal(
    await text.run(["setup", "--config", codexOnly, "--dry-run", ...id]),
    0,
  );
  assert.match(text.out.join(""), /Nothing to confirm\.\n$/u);
  assert.doesNotMatch(text.out.join(""), /Confirm with/u);
  const { text: preview } = await dryRun(codexOnly, allDone);
  const piped = fixture({ [CONFIRM]: confirmed }, { stdin: preview });
  assert.equal(
    await piped.run(["setup", "--config", codexOnly, "--confirm-stdin"]),
    66,
  );
  assert.deepEqual(piped.methods(), []);
  assert.match(piped.errors.join(""), /nothing to confirm/u);
});

void test("a setup from a file never asks without a person", async () => {
  const flags =
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'/u;
  const cases: (readonly [readonly string[], boolean])[] = [
    [["setup", "--non-interactive", "--config", codexOnly], true],
    [["--no-input", "setup", "--config", codexOnly], true],
    [["--json", "setup", "--config", codexOnly], true],
    [["setup", "--config", codexOnly], false],
    [["setup", "--non-interactive"], true],
  ];
  const runs = cases.map(async ([argv, interactive]) => {
    const run = fixture({ [PREVIEW]: toCreate }, { answer: "y", interactive });
    assert.equal(await run.run([...argv, ...id]), 64, argv.join(" "));
    assert.deepEqual(run.asked, []);
    assert.deepEqual(run.methods(), [PREVIEW]);
    assert.match(run.errors.join(""), flags);
  });
  await Promise.all(runs);
  const person = fixture(
    { [CONFIRM]: confirmed, [PREVIEW]: toCreate },
    { answer: "y", interactive: true },
  );
  assert.equal(await person.run(["setup", "--config", codexOnly, ...id]), 0);
  assert.deepEqual(person.asked, ["Use them? [y/N] "]);
});

void test("a listed CLI that waits for a person is named, after every other step is done", async () => {
  const run = fixture({ [CONFIRM]: confirmed, [PREVIEW]: toCreate });
  const argv = ["--json", "setup", "--non-interactive", "--config", both];
  assert.equal(await run.run([...argv, "--yes", ...id]), 66);
  assert.deepEqual(run.methods(), [PREVIEW, CONFIRM]);
  const output = printed(run.out.join(""));
  assert.equal(output.ok, false);
  assert.deepEqual(output.error, {
    code: "resource_not_found",
    message: `Setup needs a person for claude-code (signed out; sign in with the CLI itself first; run 'claude auth login'); then run '${RESUME}'.`,
    retryable: false,
  });
  assert.equal(
    output.result.result.preview?.plan.steps[0]?.state,
    "needs-person",
  );

  const later = fixture({ [PREVIEW]: allDone });
  assert.equal(
    await later.run(["setup", "--config", both, "--yes", ...id]),
    66,
  );
  assert.deepEqual(later.methods(), [PREVIEW]);
  assert.match(
    later.errors.join(""),
    /^maia: Setup needs a person for claude-code/u,
  );
  assert.doesNotMatch(later.out.join(""), /Already set up/u);

  const { text } = await dryRun(both);
  const piped = fixture({ [CONFIRM]: confirmed }, { stdin: text });
  assert.equal(await piped.run(["setup", "--confirm-stdin"]), 66);
  assert.deepEqual(piped.methods(), [CONFIRM]);
});

void test("each reason a listed CLI waits for a person names its command, where one exists", async () => {
  const hint =
    "maia login gateway --name <name> --base-url https://proxy.example.test --api-key-stdin";
  const endpoint = { credential: "helper", hint, host: "proxy.example.test" };
  const cases: (readonly [Item, Item, readonly (string | undefined)[]])[] = [
    [
      left("claude-code", "signed-out"),
      left("codex-cli", "signed-out"),
      ["claude auth login", "codex login"],
    ],
    [
      left("claude-code", "auth-unknown", { auth: "unknown" }),
      left("codex-cli", "auth-unknown", { auth: "unknown" }),
      ["claude auth status", "codex login status"],
    ],
    [
      left("claude-code", "settings-endpoint", {
        auth: "custom-endpoint",
        endpoint,
      }),
      left("codex-cli", "env-key-endpoint", {
        auth: "custom-endpoint",
        endpoint: { credential: "env-key", host: "proxy.example.test" },
      }),
      [hint, undefined],
    ],
    [
      left("claude-code", "name-taken", { auth: "vendor-login" }),
      left("codex-cli", "missing", { auth: "unknown" }),
      ["maia connection list", undefined],
    ],
    [
      left("claude-code", "not-on-node-path", { auth: "unknown" }),
      left("codex-cli", "approval-unavailable", { auth: "vendor-login" }),
      [undefined, undefined],
    ],
  ];
  const runs = cases.map(async ([claude, codex, commands]) => {
    const { code, text } = await dryRun(both, previewOf(claude, codex));
    assert.equal(code, 0);
    const steps = printed(text).result.result.plan?.steps ?? [];
    assert.deepEqual(
      steps.map(({ command, state }) => [state, command]),
      commands.map((command) => ["needs-person", command]),
    );
  });
  await Promise.all(runs);
});
