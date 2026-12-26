import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as Effect from "effect/Effect";
import ts from "typescript";

import type { ScriptedAnswer } from "../../testing/scripted-node.js";

import {
  assertOneSuccessLine,
  methodOf,
  NODE_NAME,
  PROTOCOL_ERROR,
  REGISTRY_LOOKUP,
  runArguments,
} from "./leaf-runs.js";

const SOURCE_ROOT = fileURLToPath(new URL("../../../src/", import.meta.url));

const sources = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === "testing" ? [] : sources(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")
      ? [path]
      : [];
  });

/** Writers of the output stream besides `command-line/emit/output.ts`, each with why it stays JSON-correct. */
const STDOUT_WRITERS: readonly (readonly [path: string, why: string])[] = [
  ["bootstrap/run.ts", "the installation failure writes its own JSON result"],
  [
    "command-tree/tree/commands.ts",
    "a completion script is shell text, not a result",
  ],
  ["connection/node-call/system-call.ts", "writes JSON when --json is set"],
  ["connection/setup/setup.ts", "prints the plan text only without --json"],
  ["remote-node/commands.ts", "writes JSON when --json is set"],
  ["session/attach.ts", "writes one JSON frame per line when --json is set"],
  [
    "terminal/commands.ts",
    "terminal shell-integration writes shell text, not a result",
  ],
];

void test("only command-line/emit/output.ts and the listed writers call io.stdout", () => {
  const writers = sources(SOURCE_ROOT)
    .map((path) => relative(SOURCE_ROOT, path))
    .filter((path) => path !== "command-line/emit/output.ts")
    .filter((path) =>
      /\bio\.stdout\(/u.test(readFileSync(join(SOURCE_ROOT, path), "utf8")),
    );
  assert.deepEqual(
    writers.toSorted(),
    STDOUT_WRITERS.map(([path]) => path).toSorted(),
  );
});

/**
 * A command of the contributor workflow: a package-manager script, a package
 * runner or a script of the repository. A person who installed the package
 * has none of them; a global install (`pnpm add -g`) is theirs.
 */
const CONTRIBUTOR_COMMAND =
  /\bpnpm\s+(?!add\s+-g\b)[\w:.@/-]+|\bnpm\s+(?:run|test|ci|exec|start)\b|\bnpx\s+\S+|\bnode\s+(?:\.\/)?scripts\/\S*/u;

/** The text of every string and template literal of a source file, with its line. */
const literalsOf = (
  path: string,
): readonly (readonly [line: number, text: string])[] => {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const found: (readonly [number, string])[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    )
      found.push([
        file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
        node.text,
      ]);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

void test("the contributor-command pattern finds a workspace script and passes what a person installed", () => {
  [
    "start it with 'pnpm dev:node' in a dev worktree",
    "run pnpm --filter @maiaos/cli test",
    "npm run build",
    "npx tsx tool.ts",
    "node scripts/quality/registry/registry-parity.mjs --inventory",
  ].forEach((text) => {
    assert.match(text, CONTRIBUTOR_COMMAND);
  });
  [
    "pnpm add -g @maiaos/cli@canary",
    "on the npm registry",
    "start it with 'maia-node --desktop'",
  ].forEach((text) => {
    assert.doesNotMatch(text, CONTRIBUTOR_COMMAND);
  });
});

void test("no text a person reads names a contributor command", () => {
  const files = sources(SOURCE_ROOT);
  assert.ok(files.length > 300, `scanned ${String(files.length)} files`);
  const found = files.flatMap((path) =>
    literalsOf(path).flatMap(([line, text]) => {
      const command = CONTRIBUTOR_COMMAND.exec(text)?.[0];
      return command === undefined
        ? []
        : [`${relative(SOURCE_ROOT, path)}:${String(line)} names '${command}'`];
    }),
  );
  assert.deepEqual(
    found,
    [],
    "A person who installed the package cannot run a contributor command: name the installed command (maia or maia-node) instead, or remove the text.",
  );
});

const CODEX_ACCOUNT = {
  configRoot: { kind: "maia-managed", path: "/private/maia/accounts/c1" },
  connectionId: "connection_c1",
  createdAt: "2026-10-01T10:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-1",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-10-01T10:00:00.000Z",
};

/** A Node that keeps one Codex account and starts its device-code sign-in. */
const loginNode = (payload: unknown): ScriptedAnswer => {
  const method = methodOf(payload);
  if (method === "connection.list")
    return { ok: true, result: { items: [CODEX_ACCOUNT], method } };
  const at = CODEX_ACCOUNT.createdAt;
  const parameters = Reflect.get(payload as object, "parameters") as {
    readonly commandId: string;
    readonly expectedRevision: string;
  };
  return method === "connection.login.start"
    ? {
        ok: true,
        result: {
          commandId: parameters.commandId,
          connection: { ...CODEX_ACCOUNT, revision: "2" },
          delivery: "new",
          expectedRevision: parameters.expectedRevision,
          login: {
            expiresAt: at,
            loginId: "login_1",
            userCode: "ABCD-EFGH",
            verificationUrl: "https://auth.openai.com/codex/device",
          },
          method,
          receipt: {
            actorId: "actor_local_user",
            aggregateRevision: "2",
            commandId: parameters.commandId,
            createdAt: at,
            eventCursor: "1",
            method,
            receiptId: "receipt_01",
            schemaVersion: 1,
            state: "succeeded",
            target: { id: "connection_c1", type: "connection" },
            updatedAt: at,
          },
        },
      }
    : PROTOCOL_ERROR;
};

void test("login codex --name … --json under --node signs in on the remote Node and prints one ok:true line", async () => {
  const seen = await Effect.runPromise(
    runArguments(
      ["--node", NODE_NAME, "--json", "login", "codex", "--name", "codex-1"],
      loginNode,
    ),
  );
  assert.equal(seen.bound.includes(NODE_NAME), true);
  assert.deepEqual(seen.remote, ["connection.list", "connection.login.start"]);
  assert.deepEqual(
    seen.local.filter((method) => method !== REGISTRY_LOOKUP),
    [],
  );
  assert.equal(seen.code, 0, `${seen.stderr} ${JSON.stringify(seen.remote)}`);
  assertOneSuccessLine(seen, "login");
});

const PREVIEW_PROOF = "p".repeat(43);

/** A Node whose setup preview has nothing left to do: Codex has its account and Claude signed out. */
const setupNode = (payload: unknown): ScriptedAnswer =>
  methodOf(payload) === "connection.system.preview"
    ? {
        ok: true,
        result: {
          actorId: "actor_local_user",
          commandId: "command_setup",
          expiresAt: "2026-10-02T10:01:00.000Z",
          inputDigest: `sha256:${"b".repeat(64)}`,
          issuedAt: "2026-10-02T10:00:00.000Z",
          items: [
            {
              auth: "vendor-login",
              executor: "claude-code",
              reason: "signed-out",
            },
            {
              auth: "vendor-login",
              connection: {
                action: "existing",
                connectionId: "connection_codex",
                maxConcurrentSessions: 4,
                name: "codex",
              },
              executable: {
                action: "existing",
                path: "/usr/local/bin/codex",
              },
              executor: "codex-cli",
            },
          ],
          method: "connection.system.preview",
          proof: PREVIEW_PROOF,
        },
      }
    : PROTOCOL_ERROR;

const execSetup = (argv: readonly string[]) =>
  Effect.runPromise(runArguments(argv, setupNode));

/**
 * The JSON success writers besides `command-line/emit/output.ts`: `setup`
 * (connection/node-call/system-call.ts) and `node list`
 * (remote-node/commands.ts, which manages this machine and so refuses
 * --node). The other writers print no JSON success: session/attach.ts
 * streams NDJSON frames, bootstrap/run.ts writes install failures, and
 * `completion` prints shell text.
 */
void test("setup and node list print one ok:true line under --json", async () => {
  const local = await execSetup([
    "--json",
    "setup",
    "--no-project",
    "--command-id",
    "command_setup",
  ]);
  const named = await execSetup([
    "--node",
    NODE_NAME,
    "--json",
    "setup",
    "--command-id",
    "command_setup",
  ]);
  const list = await execSetup(["--json", "node", "list"]);
  assert.equal(local.code, 0, local.stderr);
  assertOneSuccessLine(local, "setup");
  assertOneSuccessLine(named, "setup --node");
  assertOneSuccessLine(list, "node list");
  assert.deepEqual(local.local, ["connection.system.preview"]);
  assert.deepEqual(named.remote, ["connection.system.preview"]);
});
