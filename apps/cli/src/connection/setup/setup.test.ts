import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { type CliIo, makeCli } from "../../index.js";
import {
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../../testing/scripted-node.js";
import {
  codexExecutable,
  confirmed,
  digest,
  existingCapped,
  fixture,
  gatewayHint,
  piPath,
  previewOf,
  proof,
  toCreate,
  toCreateCapped,
} from "../testing/system.js";

void test("setup --yes previews, then confirms the exact preview", async () => {
  const run = fixture({
    ["connection.system.confirm"]: confirmed,
    ["connection.system.preview"]: toCreateCapped,
  });
  const argv = [
    "setup",
    "--yes",
    "--max-sessions",
    "6",
    "--command-id",
    "command_setup",
  ];
  assert.equal(await run.run(argv), 0);
  assert.deepEqual(run.requests, [
    {
      method: "connection.system.preview",
      parameters: {
        commandId: "command_setup",
        includeIntegrations: true,
        maxConcurrentSessions: 6,
      },
    },
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        inputDigest: digest,
        maxConcurrentSessions: 6,
        proof,
      },
    },
  ]);
  const shown = run.out.join("");
  assert.ok(shown.includes(gatewayHint));
  assert.match(
    shown,
    /claude-code: skipped, its custom endpoint lives in ~\/\.claude\/settings\.json/u,
  );
  assert.match(
    shown,
    /codex-cli 0\.160\.0: create account codex \(system default, 6 Sessions\); approve \/Users\/example\/\.local\/bin\/codex/u,
  );
  assert.match(
    shown,
    /codex-cli: account codex \(connection_codex\), created, executable approved/u,
  );
  assert.equal(run.asked.length, 0);
});

void test("setup on a Node whose usable executor is an approved pi alone is already set up", async () => {
  const done = fixture({
    ["connection.system.preview"]: {
      ...previewOf({ auth: "none", reason: "signed-out" }),
      includeIntegrations: true,
      integrations: [
        { executable: { action: "existing", path: piPath }, executor: "pi" },
      ],
    },
  });
  assert.equal(await done.run(["setup", "--command-id", "command_setup"]), 0);
  assert.equal(done.requests.length, 1);
  assert.match(done.out.join(""), /Already set up\.\n$/u);
});

void test("setup asks a person and changes nothing on no", async () => {
  const declined = fixture(
    { ["connection.system.preview"]: toCreate },
    { answer: "n", interactive: true },
  );
  assert.equal(
    await declined.run(["setup", "--command-id", "command_setup"]),
    1,
  );
  assert.deepEqual(declined.asked, ["Use them? [y/N] "]);
  assert.equal(declined.requests.length, 1);
  assert.match(declined.errors.join(""), /Cancelled; nothing changed/u);

  const accepted = fixture(
    {
      ["connection.system.confirm"]: confirmed,
      ["connection.system.preview"]: toCreate,
    },
    { answer: "yes", interactive: true },
  );
  assert.equal(
    await accepted.run(["setup", "--command-id", "command_setup"]),
    0,
  );
  assert.equal(accepted.requests.length, 2);
});

void test("setup without a person needs --yes and --json prints both results", async () => {
  const refused = fixture({ ["connection.system.preview"]: toCreate });
  assert.equal(
    await refused.run(["--json", "setup", "--command-id", "command_setup"]),
    64,
  );
  assert.equal(refused.requests.length, 1);
  assert.match(
    refused.out.join("") + refused.errors.join(""),
    /No person can confirm here: preview with '--dry-run', then pipe that preview to '--confirm-stdin', or confirm at once with '--yes'/u,
  );

  const json = fixture({
    ["connection.system.confirm"]: confirmed,
    ["connection.system.preview"]: toCreate,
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
  const printed = JSON.parse(json.out.join("")) as {
    readonly result: {
      readonly result: { readonly preview: { readonly plan: unknown } };
    };
  };
  const { plan } = printed.result.result.preview;
  assert.deepEqual(printed, {
    ok: true,
    result: {
      command: "setup",
      result: {
        preview: {
          ...toCreate,
          items: [
            toCreate.items[0],
            {
              ...toCreate.items[1],
              executable: { ...codexExecutable, pathScope: "node-local" },
            },
          ],
          plan,
        },
        result: confirmed,
      },
    },
  });
  assert.equal(
    (plan as { readonly noProject?: string }).noProject,
    "the working directory is not inside a Git repository",
  );
});

void test("setup with nothing to do confirms nothing", async () => {
  const done = fixture({
    ["connection.system.preview"]: previewOf({
      connection: {
        action: "existing",
        connectionId: "connection_codex",
        maxConcurrentSessions: 4,
        name: "codex",
      },
      executable: {
        action: "existing",
        path: "/Users/example/.local/bin/codex",
      },
    }),
  });
  assert.equal(await done.run(["setup", "--command-id", "command_setup"]), 0);
  assert.equal(done.requests.length, 1);
  assert.match(
    done.out.join(""),
    /use account codex \(4 Sessions\); executable already approved[\s\S]*Already set up\./u,
  );

  const none = fixture({
    ["connection.system.preview"]: previewOf({
      auth: "none",
      reason: "signed-out",
    }),
  });
  assert.equal(await none.run(["setup", "--command-id", "command_setup"]), 66);
  assert.match(none.out.join(""), /codex-cli: skipped, signed out/u);
  assert.match(
    none.errors.join(""),
    /No installed CLI is usable: claude-code its custom endpoint lives in ~\/\.claude\/settings\.json, which Maia's Claude Sessions do not load; .*; codex-cli signed out; sign in with the CLI itself first; run 'codex login'\./u,
  );

  const noneJson = fixture({
    ["connection.system.preview"]: previewOf({
      auth: "none",
      reason: "signed-out",
    }),
  });
  assert.equal(
    await noneJson.run(["--json", "setup", "--command-id", "command_setup"]),
    66,
  );
  assert.equal(noneJson.out.join(""), "");
  assert.deepEqual(JSON.parse(noneJson.errors.join("")), {
    error: {
      code: "resource_not_found",
      message: `No installed CLI is usable: claude-code its custom endpoint lives in ~/.claude/settings.json, which Maia's Claude Sessions do not load; ${gatewayHint}; codex-cli signed out; sign in with the CLI itself first; run 'codex login'.`,
      retryable: false,
    },
    ok: false,
  });
});

void test("setup --dry-run prints the Node's preview, cap included, for --confirm-stdin", async () => {
  const previewed = fixture({ ["connection.system.preview"]: toCreateCapped });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--max-sessions",
      "6",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  assert.equal(
    (
      JSON.parse(printed) as {
        readonly result: { readonly result: Record<string, unknown> };
      }
    ).result.result.maxConcurrentSessions,
    6,
  );
  const piping = fixture({ ["connection.system.confirm"]: confirmed });
  const written: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      written.push(text);
    },
    stdin: () => Effect.succeed(printed),
    stdout: (text) => {
      written.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            () => ({ ok: true, result: confirmed }),
            piping.requests,
          ),
        ),
      ),
    ),
  );
  assert.equal(
    await Effect.runPromise(cli(["setup", "--confirm-stdin"], "0.0.0", io)),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.system.confirm",
      parameters: {
        commandId: "command_setup",
        inputDigest: digest,
        maxConcurrentSessions: 6,
        proof,
      },
    },
  ]);
});

void test("a dry-run preview with notes still confirms through --confirm-stdin", async () => {
  const previewed = fixture({
    ["connection.system.preview"]: existingCapped(2, codexExecutable),
  });
  assert.equal(
    await previewed.run([
      "--json",
      "setup",
      "--dry-run",
      "--max-sessions",
      "4",
      "--command-id",
      "command_setup",
    ]),
    0,
  );
  const printed = previewed.out.join("");
  assert.match(printed, /"notes":\["existing account codex keeps Sessions<=2/u);
  const piping = fixture({ ["connection.system.confirm"]: confirmed });
  const written: string[] = [];
  const io: CliIo = {
    stderr: (text) => {
      written.push(text);
    },
    stdin: () => Effect.succeed(printed),
    stdout: (text) => {
      written.push(text);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(
          scriptedTransport(
            () => ({ ok: true, result: confirmed }),
            piping.requests,
          ),
        ),
      ),
    ),
  );
  assert.equal(
    await Effect.runPromise(cli(["setup", "--confirm-stdin"], "0.0.0", io)),
    0,
  );
  assert.deepEqual(piping.requests, [
    {
      method: "connection.system.confirm",
      parameters: { commandId: "command_setup", inputDigest: digest, proof },
    },
  ]);
});
