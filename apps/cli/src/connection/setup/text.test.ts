import assert from "node:assert/strict";
import test from "node:test";

import {
  approved,
  confirmed,
  detected,
  digest,
  existingCapped,
  fixture,
  gatewayHint,
  piPath,
  previewOf,
  proof,
  receipt,
  toCreate,
} from "../testing/system.js";

void test("setup with no usable executor names why it skipped pi too", async () => {
  const none = fixture({
    ["connection.system.preview"]: {
      ...previewOf({ auth: "none", reason: "signed-out" }),
      includeIntegrations: true,
      integrations: [{ executor: "pi", reason: "not-on-node-path" }],
    },
  });
  assert.equal(
    await none.run(["--json", "setup", "--command-id", "command_setup"]),
    66,
  );
  const { error } = JSON.parse(none.errors.join("")) as {
    readonly error: { readonly message: string };
  };
  assert.match(
    error.message,
    /; pi not on the Node's PATH; start the Node from a shell that finds it\.$/u,
  );
});

void test("connection detect lists pi, and setup plans and confirms its approval", async () => {
  const detect = fixture({
    ["connection.detect"]: {
      ...detected,
      integrations: [
        {
          binary: { found: true, onNodePath: true, path: piPath },
          executableApproved: false,
          executor: "pi",
        },
      ],
    },
  });
  assert.equal(await detect.run(["connection", "detect"]), 0);
  assert.match(
    detect.out.join(""),
    /\npi \/usr\/local\/bin\/pi: executable not approved; signs in through a gateway account\n$/u,
  );

  const preview = {
    ...toCreate,
    includeIntegrations: true,
    integrations: [
      { executable: { action: "approve", path: piPath }, executor: "pi" },
    ],
  };
  const previewed = fixture({ ["connection.system.preview"]: preview });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  const shown = JSON.parse(printed) as {
    readonly result: {
      readonly result: {
        readonly integrations: unknown;
        readonly plan: { readonly steps: readonly unknown[] };
      };
    };
  };
  assert.deepEqual(shown.result.result.integrations, [
    {
      executable: { action: "approve", path: piPath, pathScope: "node-local" },
      executor: "pi",
    },
  ]);
  assert.deepEqual(shown.result.result.plan.steps.at(-1), {
    executor: "pi",
    state: "change",
    step: "executable",
    text: "approve the installed build (version unknown)",
  });

  const withPi = {
    ...confirmed,
    integrations: [
      {
        approvalReceipt: receipt("integration.apply.pi", {
          id: "pi",
          type: "integration-authorization",
        }),
        executor: "pi",
      },
    ],
  };
  const yes = fixture({
    ["connection.system.confirm"]: withPi,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await yes.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.deepEqual(yes.requests, [
    {
      method: "connection.system.preview",
      parameters: { commandId: "command_setup", includeIntegrations: true },
    },
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        includeIntegrations: true,
        inputDigest: digest,
        proof,
      },
    },
  ]);
  assert.match(yes.out.join(""), /\n {2}pi: approve \/usr\/local\/bin\/pi\n/u);
  assert.match(yes.out.join(""), /\npi: executable approved\n/u);
});

void test("setup --yes --json adopts a custom endpoint with the CLI's own config, and the account shows its host", async () => {
  const endpoint = {
    credential: "helper",
    hint: gatewayHint,
    host: "proxy.example.test",
  } as const;
  const claudeExecutable = {
    action: "approve",
    path: "/Users/example/.local/bin/claude",
    version: "2.1.287",
  } as const;
  const preview = {
    ...toCreate,
    items: [
      {
        auth: "custom-endpoint",
        connection: {
          action: "create",
          maxConcurrentSessions: 2,
          name: "claude",
        },
        endpoint,
        executable: claudeExecutable,
        executor: "claude-code",
      },
      { auth: "vendor-login", executor: "codex-cli", reason: "name-taken" },
    ],
  };
  const adopted = {
    ...confirmed,
    items: [
      {
        approvalReceipt: receipt("integration.apply.claude-code", {
          id: "claude-code",
          type: "integration-authorization",
        }),
        connection: {
          ...confirmed.items[0]?.connection,
          connectionId: "connection_claude",
          endpoint: { credential: "cli-config", host: "proxy.example.test" },
          executor: "claude-code",
          maxConcurrentSessions: 2,
          name: "claude",
        },
        connectionReceipt: receipt("connection.create", {
          id: "connection_claude",
          type: "connection",
        }),
        executor: "claude-code",
      },
    ],
  };
  const text = fixture({
    ["connection.system.confirm"]: adopted,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await text.run(["setup", "--yes", "--command-id", "command_setup"]),
    0,
  );
  assert.match(
    text.out.join(""),
    /claude-code 2\.1\.287: create account claude \(system default, 2 Sessions\); approve \/Users\/example\/\.local\/bin\/claude, through proxy\.example\.test/u,
  );
  const json = fixture({
    ["connection.system.confirm"]: adopted,
    ["connection.system.preview"]: preview,
  });
  assert.equal(
    await json.run([
      "--json",
      "setup",
      "--yes",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const written = json.out.join("");
  assert.match(
    written,
    /"endpoint":\{"credential":"cli-config","host":"proxy\.example\.test"\}/u,
  );
  assert.doesNotMatch(written, /apiKeyHelper|ANTHROPIC_AUTH_TOKEN/u);
  assert.deepEqual(
    (json.requests as { readonly method: string }[]).map(
      (request) => request.method,
    ),
    ["connection.system.preview", "connection.system.confirm"],
  );
});

const runCapped = (argv: readonly string[], cap = 2) => {
  const done = fixture({
    ["connection.system.preview"]: existingCapped(cap, approved),
  });
  return done
    .run([...argv, "--command-id", "command_setup"])
    .then((code) => ({ code, out: done.out.join("") }));
};

void test("setup --max-sessions tells how an existing account keeps its cap", async () => {
  const note =
    "existing account codex keeps Sessions<=2, not 4; use 'maia connection capacity set codex --max-sessions 4 --expected-revision <revision>' to change it.";
  const text = await runCapped(["setup", "--max-sessions", "4"]);
  assert.equal(text.code, 0);
  assert.match(text.out, /use account codex \(2 Sessions\)/u);
  assert.ok(text.out.includes(`  note: ${note}\n`));
  assert.ok(text.out.includes("Already set up."));
  const same = await runCapped(["setup", "--max-sessions", "4"], 4);
  assert.equal(same.out.includes("note:"), false);
  const unasked = await runCapped(["setup"]);
  assert.equal(unasked.out.includes("note:"), false);
  const json = await runCapped(["--json", "setup", "--max-sessions", "4"]);
  assert.deepEqual(
    (
      JSON.parse(json.out) as {
        readonly result: {
          readonly result: { readonly preview: { readonly notes: unknown } };
        };
      }
    ).result.result.preview.notes,
    [note],
  );
});
