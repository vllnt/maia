import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as Effect from "effect/Effect";

import { type CliIo, makeCli } from "../index.js";
import {
  NO_REMOTE_NODES,
  type ScriptedAnswer,
  scriptedConnection,
  scriptedConnector,
  scriptedDependencies,
  scriptedTransport,
} from "../testing/scripted-node.js";

import { AT, HISTORY, HOME, PROJECT, SHOWN } from "./testing/fixture.js";

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

const receiptOf = (method: string, commandId: unknown, revision: string) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: AT,
  eventCursor: "9",
  method,
  receiptId: "receipt_patch",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: PROJECT, type: "project_page" },
  updatedAt: AT,
});

/** A patch of `blk_stale` conflicts; any other lands as revision 4. */
const patched = (parameters: unknown): ScriptedAnswer => {
  const commandId = field(parameters, "commandId");
  const ops = field(parameters, "ops");
  const first: unknown = Array.isArray(ops) ? ops[0] : undefined;
  if (field(first, "blockId") === "blk_stale")
    return {
      ok: true,
      result: {
        code: "page_revision_conflict",
        conflicts: [
          {
            blockId: "blk_stale",
            changedBy: { principal: { id: "person_owner", kind: "person" } },
            diff: ["body.text"],
            expectedRevision: "1",
          },
        ],
        method: "project.page.patch",
        outcome: "conflict",
        pageId: PROJECT,
        pageRevision: "3",
      },
    };
  return {
    ok: true,
    result: {
      blockIds: ["blk_about"],
      commandId,
      delivery: "new",
      method: "project.page.patch",
      outcome: "applied",
      page: { ...HOME, revision: "4" },
      receipt: receiptOf("project.page.patch", commandId, "4"),
    },
  };
};

/** A Node that keeps one Project's Home and answers every page read with it. */
const answer = (payload: unknown): ScriptedAnswer => {
  const method = field(payload, "method");
  if (method === "project.page.patch")
    return patched(field(payload, "parameters"));
  if (method === "project.page.list") {
    const { blocks: _blocks, ...summary } = HOME;
    return {
      ok: true,
      result: { method, pages: [summary], projectId: PROJECT },
    };
  }
  const parameters = field(payload, "parameters");
  const pageId = field(parameters, "pageId");
  const slug = field(parameters, "slug");
  if (method === "project.page.history")
    return {
      ok: true,
      result: { ...HISTORY, pageId: pageId ?? HISTORY.pageId },
    };
  if (slug === "missing")
    return {
      error: {
        code: "resource_not_found",
        message: "The Project has no page with that slug.",
        retryable: false,
      },
      ok: false,
    };
  return {
    ok: true,
    result: {
      ...SHOWN,
      page: { ...HOME, id: pageId ?? HOME.id, slug: slug ?? HOME.slug },
    },
  };
};

const fixture = () => {
  const requests: unknown[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    stderr: (chunk) => {
      stderr.push(chunk);
    },
    stdout: (chunk) => {
      stdout.push(chunk);
    },
  };
  const cli = makeCli(
    scriptedDependencies(
      scriptedConnector(
        scriptedConnection(scriptedTransport(answer, requests)),
      ),
      NO_REMOTE_NODES,
    ),
  );
  return {
    parameters: () =>
      requests.map((payload) => [
        field(payload, "method"),
        field(payload, "parameters"),
      ]),
    run: (argv: readonly string[]) => Effect.runPromise(cli(argv, "0.0.0", io)),
    stderr: () => stderr.join(""),
    stdout: () => stdout.join(""),
  };
};

const PAGE = ["project", "page"] as const;
const OF_PROJECT = ["--project", PROJECT] as const;

void test("page show reads the Home by slug unless a page or another slug is named", async () => {
  const node = fixture();
  assert.equal(
    await node.run([...PAGE, "show", ...OF_PROJECT]),
    0,
    node.stderr(),
  );
  assert.equal(
    await node.run([...PAGE, "show", ...OF_PROJECT, "--page", "page_2"]),
    0,
  );
  assert.equal(
    await node.run([...PAGE, "show", ...OF_PROJECT, "--slug", "release"]),
    0,
  );
  assert.deepEqual(node.parameters(), [
    ["project.page.show", { projectId: PROJECT, slug: "home" }],
    ["project.page.show", { pageId: "page_2", projectId: PROJECT }],
    ["project.page.show", { projectId: PROJECT, slug: "release" }],
  ]);
  assert.match(node.stdout(), /^Title: +Home\n/u);
});

void test("page list asks for archived pages only with --state all", async () => {
  const node = fixture();
  assert.equal(await node.run([...PAGE, "list", ...OF_PROJECT]), 0);
  assert.equal(
    await node.run([...PAGE, "list", ...OF_PROJECT, "--state", "all"]),
    0,
  );
  assert.deepEqual(node.parameters(), [
    ["project.page.list", { projectId: PROJECT }],
    ["project.page.list", { includeArchived: true, projectId: PROJECT }],
  ]);
  assert.match(node.stdout(), /\nhome +Home +active +3 /u);
});

void test("page history reads the Home's history by default, 20 at a time, and continues with --before", async () => {
  const node = fixture();
  assert.equal(await node.run([...PAGE, "history", "read", ...OF_PROJECT]), 0);
  assert.equal(
    await node.run([
      ...PAGE,
      "history",
      "read",
      ...OF_PROJECT,
      "--page",
      "page_2",
      "--before",
      "2",
      "--limit",
      "50",
    ]),
    0,
  );
  assert.deepEqual(node.parameters(), [
    [
      "project.page.history",
      { limit: 20, pageId: PROJECT, projectId: PROJECT },
    ],
    [
      "project.page.history",
      { beforeRevision: "2", limit: 50, pageId: "page_2", projectId: PROJECT },
    ],
  ]);
  assert.match(node.stdout(), /\nnext: --before 2\n/u);
});

void test("--json prints the Node's result as the SDK returns it", async () => {
  const node = fixture();
  assert.equal(await node.run([...PAGE, "show", ...OF_PROJECT, "--json"]), 0);
  assert.deepEqual(JSON.parse(node.stdout()), {
    ok: true,
    result: { command: "project.page.show", result: SHOWN },
  });
});

void test("a usage error never reaches the Node", async () => {
  const node = fixture();
  assert.equal(
    await node.run([
      ...PAGE,
      "show",
      ...OF_PROJECT,
      "--page",
      "page_2",
      "--slug",
      "home",
    ]),
    64,
  );
  assert.equal(await node.run([...PAGE, "show"]), 64);
  assert.equal(
    await node.run([
      ...PAGE,
      "history",
      "read",
      ...OF_PROJECT,
      "--limit",
      "51",
    ]),
    64,
  );
  assert.deepEqual(node.parameters(), []);
  assert.match(
    node.stderr(),
    /Options '--page' and '--slug' each name a page/u,
  );
  assert.match(
    node.stderr(),
    /Pass --project: No registered Project contains this folder/u,
  );
  assert.match(node.stderr(), /'--limit' must be an integer from 1 to 50/u);
});

void test("a Node refusal prints its code with --json and exits non-zero", async () => {
  const node = fixture();
  const code = await node.run([
    ...PAGE,
    "show",
    ...OF_PROJECT,
    "--slug",
    "missing",
    "--json",
  ]);
  assert.notEqual(code, 0);
  assert.match(node.stdout() + node.stderr(), /"resource_not_found"/u);
});

/** A file in its own temporary folder, removed after the test. */
const fileOf = (
  t: { readonly after: (run: () => void) => void },
  text: string,
) => {
  const folder = mkdtempSync(join(tmpdir(), "maia-page-"));
  t.after(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const path = join(folder, "ops.json");
  writeFileSync(path, text);
  return path;
};

const setAbout = (blockId: string) =>
  JSON.stringify({
    ops: [
      {
        blockId,
        body: { text: "Ship the pages." },
        expectedRevision: "1",
        op: "block.set",
        type: "markdown",
      },
    ],
    pageId: PROJECT,
  });

void test("page patch sends the file's parameters with the Project and the command id", async (t) => {
  const node = fixture();
  const file = fileOf(t, setAbout("blk_about"));
  assert.equal(
    await node.run([
      ...PAGE,
      "patch",
      ...OF_PROJECT,
      "--file",
      file,
      "--command-id",
      "command_cli",
      "--json",
    ]),
    0,
    node.stderr(),
  );
  assert.deepEqual(node.parameters(), [
    [
      "project.page.patch",
      {
        commandId: "command_cli",
        ops: [
          {
            blockId: "blk_about",
            body: { text: "Ship the pages." },
            expectedRevision: "1",
            op: "block.set",
            type: "markdown",
          },
        ],
        pageId: PROJECT,
        projectId: PROJECT,
      },
    ],
  ]);
  assert.deepEqual(JSON.parse(node.stdout()), {
    ok: true,
    result: {
      command: "project.page.patch",
      result: {
        blockIds: ["blk_about"],
        commandId: "command_cli",
        delivery: "new",
        method: "project.page.patch",
        outcome: "applied",
        page: { ...HOME, revision: "4" },
        receipt: receiptOf("project.page.patch", "command_cli", "4"),
      },
    },
  });
});

void test("page patch prints a conflict as the blocks to read again", async (t) => {
  const node = fixture();
  const file = fileOf(t, setAbout("blk_stale"));
  assert.equal(
    await node.run([...PAGE, "patch", ...OF_PROJECT, "--file", file]),
    0,
    node.stderr(),
  );
  assert.match(node.stdout(), /^Conflict: nothing changed\./u);
  assert.match(node.stdout(), /blk_stale\s+expected 1\s+archived/u);
});

void test("a page write refuses a file that is not one object or that names the Project", async (t) => {
  const node = fixture();
  const list = fileOf(t, "[]");
  const named = fileOf(
    t,
    JSON.stringify({ pageId: PROJECT, projectId: PROJECT }),
  );
  assert.equal(
    await node.run([...PAGE, "patch", ...OF_PROJECT, "--file", list]),
    64,
  );
  assert.equal(
    await node.run([...PAGE, "move", ...OF_PROJECT, "--file", named]),
    64,
  );
  assert.deepEqual(node.parameters(), []);
  assert.match(node.stderr(), /must hold one JSON object/u);
  assert.match(node.stderr(), /The file names projectId/u);
});
