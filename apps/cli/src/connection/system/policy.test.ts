import assert from "node:assert/strict";
import test from "node:test";

import { at, digest, fixture, proof, receipt } from "../testing/system.js";

const policyPreview = (
  current: "notify" | "off",
  policy: "notify" | "off",
) => ({
  actorId: "actor_local_user",
  authorizationRevision: 3,
  commandId: "command_policy",
  current,
  executor: "codex-cli",
  expiresAt: "2026-10-02T10:01:00.000Z",
  inputDigest: digest,
  issuedAt: at,
  method: "connection.upkeep.preview",
  policy,
  policyRevision: 0,
  proof,
});
const policySet = {
  actorId: "actor_local_user",
  commandId: "command_policy",
  delivery: "new",
  executor: "codex-cli",
  inputDigest: digest,
  method: "connection.upkeep.confirm",
  policy: "off",
  policyRevision: 1,
  receipt: receipt("connection.upkeep.confirm", {
    id: "codex",
    type: "integration-authorization",
  }),
};
const setOff = [
  "connection",
  "update-policy",
  "set",
  "codex-cli",
  "off",
  "--command-id",
  "command_policy",
];

void test("update-policy set --yes previews, then confirms the exact preview", async () => {
  const run = fixture({
    ["connection.upkeep.confirm"]: policySet,
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await run.run([...setOff, "--yes"]), 0);
  assert.deepEqual(run.requests, [
    {
      method: "connection.upkeep.preview",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        policy: "off",
      },
    },
    {
      method: "connection.upkeep.confirm",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        inputDigest: digest,
        policy: "off",
        proof,
      },
    },
  ]);
  const shown = run.out.join("");
  assert.match(
    shown,
    /codex-cli: update policy notify -> off\. Maia stops proposing updates/u,
  );
  assert.match(shown, /codex-cli: update policy off \(receipt receipt_01\)/u);
});

void test("update-policy set --confirm-stdin confirms a piped --dry-run preview once, without previewing again", async () => {
  const dry = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await dry.run(["--json", ...setOff, "--dry-run"]), 0);
  const piping = fixture(
    {
      ["connection.upkeep.confirm"]: policySet,
      ["connection.upkeep.preview"]: policyPreview("notify", "off"),
    },
    { stdin: dry.out.join("") },
  );
  assert.equal(
    await piping.run([
      "--json",
      "connection",
      "update-policy",
      "set",
      "--confirm-stdin",
    ]),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.upkeep.confirm",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        inputDigest: digest,
        policy: "off",
        proof,
      },
    },
  ]);
  assert.equal(
    JSON.parse(piping.out.join("")).result.command,
    "connection.update-policy.set",
  );
});

void test("update-policy set asks a person, and a policy already held changes nothing", async () => {
  const declined = fixture(
    { ["connection.upkeep.preview"]: policyPreview("notify", "off") },
    { answer: "n", interactive: true },
  );
  assert.equal(await declined.run(setOff), 1);
  assert.deepEqual(declined.asked, ["Change it? [y/N] "]);
  assert.equal(declined.requests.length, 1);
  const nobody = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await nobody.run(setOff), 64);
  assert.deepEqual(nobody.requests, [
    {
      method: "connection.upkeep.preview",
      parameters: {
        commandId: "command_policy",
        executor: "codex-cli",
        policy: "off",
      },
    },
  ]);
  assert.match(
    nobody.errors.join(""),
    /preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'/u,
  );
  const held = fixture({
    ["connection.upkeep.preview"]: policyPreview("off", "off"),
  });
  assert.equal(await held.run([...setOff, "--yes"]), 0);
  assert.equal(held.requests.length, 1);
  assert.match(
    held.out.join(""),
    /update policy is already off; nothing changed\./u,
  );
});

void test("update-policy set --dry-run only previews, and bad input sends nothing", async () => {
  const dry = fixture({
    ["connection.upkeep.preview"]: policyPreview("notify", "off"),
  });
  assert.equal(await dry.run([...setOff, "--dry-run"]), 0);
  assert.equal(dry.requests.length, 1);
  assert.match(
    dry.out.join(""),
    /Confirm with: maia --json connection update-policy set/u,
  );
  const refused = await Promise.all(
    [
      ["connection", "update-policy", "set", "codex-cli", "always", "--yes"],
      ["connection", "update-policy", "set", "codex", "off", "--yes"],
      ["connection", "update-policy", "set", "codex-cli", "--yes"],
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
