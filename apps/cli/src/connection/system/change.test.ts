import assert from "node:assert/strict";
import test from "node:test";

import {
  at,
  digest,
  fixture,
  installed,
  installPlan,
  proof,
  receipt,
} from "../testing/system.js";

const installPreview = {
  actorId: "actor_local_user",
  commandId: "command_install",
  executor: "codex-cli",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "harness.install.preview",
  plan: installPlan,
  proof,
  state: "ready",
};

const install = [
  "connection",
  "install",
  "codex-cli",
  "--command-id",
  "command_install",
];
const installConfirm = {
  method: "harness.install.confirm",
  parameters: {
    commandId: "command_install",
    executor: "codex-cli",
    inputDigest: digest,
    proof,
  },
};

void test("connection install --yes shows the npm plan, then confirms the exact preview", async () => {
  const run = fixture({
    ["harness.install.confirm"]: installed,
    ["harness.install.preview"]: installPreview,
  });
  assert.equal(await run.run([...install, "--yes"]), 0);
  assert.deepEqual(run.requests, [
    {
      method: "harness.install.preview",
      parameters: { commandId: "command_install", executor: "codex-cli" },
    },
    installConfirm,
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /codex-cli: install 0\.160\.0, released 2026-09-20, into \/Users\/example\/\.local\n {2}npm install --global/u,
  );
  assert.match(
    shown,
    /codex-cli: 0\.160\.0 at \/Users\/example\/\.local\/bin\/codex, approved \(receipt receipt_01\)/u,
  );
});

void test("connection install --confirm-stdin confirms a piped --dry-run plan without planning again", async () => {
  const dry = fixture({ ["harness.install.preview"]: installPreview });
  assert.equal(await dry.run(["--json", ...install, "--dry-run"]), 0);
  const piping = fixture(
    { ["harness.install.confirm"]: installed },
    { stdin: dry.out.join("") },
  );
  assert.equal(
    await piping.run(["--json", "connection", "install", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(piping.requests, [installConfirm]);
  const declined = fixture(
    { ["harness.install.preview"]: installPreview },
    { answer: "n", interactive: true },
  );
  assert.equal(await declined.run(install), 1);
  assert.deepEqual(declined.asked, ["Go ahead? [y/N] "]);
  assert.equal(declined.requests.length, 1);
});

void test("connection update confirms the exact preview as an update, with --yes or piped", async () => {
  const update = ["connection", "update", "codex-cli"];
  const answers = {
    ["harness.update.confirm"]: {
      ...installed,
      commandId: "command_update",
      method: "harness.update.confirm",
      receipt: receipt("harness.update.confirm", {
        id: "codex-cli",
        type: "harness",
      }),
    },
    ["harness.update.preview"]: {
      ...installPreview,
      commandId: "command_update",
      method: "harness.update.preview",
    },
  };
  const confirm = {
    method: "harness.update.confirm",
    parameters: { ...installConfirm.parameters, commandId: "command_update" },
  };
  const yes = fixture(answers);
  assert.equal(
    await yes.run([...update, "--command-id", "command_update", "--yes"]),
    0,
  );
  assert.deepEqual(yes.requests, [
    {
      method: "harness.update.preview",
      parameters: { commandId: "command_update", executor: "codex-cli" },
    },
    confirm,
  ]);
  const dry = fixture(answers);
  assert.equal(
    await dry.run([
      "--json",
      ...update,
      "--command-id",
      "command_update",
      "--dry-run",
    ]),
    0,
  );
  const piped = fixture(answers, { stdin: dry.out.join("") });
  assert.equal(
    await piped.run(["--json", "connection", "update", "--confirm-stdin"]),
    0,
  );
  assert.deepEqual(piped.requests, [confirm]);
});

const blockedUpdate = (reason: string, hint?: string) =>
  fixture({
    ["harness.update.preview"]: {
      actorId: "actor_local_user",
      commandId: "command_update",
      executor: "claude-code",
      ...(hint === undefined ? {} : { hint }),
      method: "harness.update.preview",
      reason,
      state: "blocked",
    },
  });

void test("connection update says why nothing changed, and bad input sends nothing", async () => {
  const update = [
    "connection",
    "update",
    "claude-code",
    "--command-id",
    "command_update",
    "--yes",
  ];
  const current = blockedUpdate("no-eligible-version");
  assert.equal(await current.run(update), 0);
  assert.match(current.out.join(""), /at least 7 days old; nothing changed/u);
  const elsewhere = blockedUpdate("installed-another-way", "claude update");
  assert.equal(await elsewhere.run(update), 1);
  assert.equal(elsewhere.requests.length, 1);
  assert.match(
    elsewhere.out.join(""),
    /claude-code was installed another way; update it the same way\.\n {2}claude update\n/u,
  );
  const refused = await Promise.all(
    [
      ["connection", "install", "codex", "--yes"],
      ["connection", "install", "--yes"],
      ["connection", "update", "codex-cli", "--yes", "--dry-run"],
    ].map(async (argv) => {
      const bad = fixture({});
      return [await bad.run(argv), bad.requests.length];
    }),
  );
  assert.deepEqual(refused, [
    [64, 0],
    [64, 0],
    [64, 0],
  ]);
});
