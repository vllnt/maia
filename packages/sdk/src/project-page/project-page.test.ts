import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import { createLocalNodeClient, MaiaClientError } from "../index.js";

const at = "2026-12-03T10:00:00.000Z";
const actor = { principal: { id: "local-user", kind: "person" } } as const;
const block = {
  body: { text: "Ships Pages v1." },
  id: "blk_intro",
  keeper: "node",
  purpose: "What this Project is for.",
  revision: "1",
  type: "markdown",
} as const;
const page = (revision: string, state = "active") => ({
  blocks: [block],
  createdAt: at,
  id: "page_01",
  order: 0,
  projectId: "project_01",
  purpose: "The Project at a glance.",
  revision,
  schemaVersion: "maia.page/v1",
  slug: "home",
  state,
  structureRevision: "1",
  title: "Home",
  updatedAt: at,
  updatedBy: actor,
});
const pageTarget = { id: "page_01", type: "project_page" } as const;
const receipt = (
  { commandId, method }: { commandId: string; method: string },
  revision: string,
  target: { readonly id: string; readonly type: string } = pageTarget,
) => ({
  actorId: "actor_local_user",
  aggregateRevision: revision,
  commandId,
  createdAt: at,
  eventCursor: "1",
  method,
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target,
  updatedAt: at,
});
const written = (method: string, commandId: string, revision: string) => ({
  commandId,
  delivery: "new",
  method,
  page: page(
    revision,
    method === "project.page.archive" ? "archived" : "active",
  ),
  receipt: receipt({ commandId, method }, revision),
});
const { blocks: _blocks, ...summary } = page("1");

const clientFor = (result: unknown, seen: unknown[] = []) =>
  createLocalNodeClient({
    request: (envelope) => {
      seen.push(envelope.payload);
      return Effect.runPromise(
        Effect.succeed({
          correlationId: envelope.messageId,
          kind: "response" as const,
          messageId: "response_01",
          payload: { ok: true as const, result },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        }),
      );
    },
  });
const options = { messageId: "request_01" };
const isOutcomeUnknown = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "outcome_unknown";
const isInvalidResponse = (error: unknown): boolean =>
  error instanceof MaiaClientError && error.code === "invalid_response";

const createInput = {
  commandId: "command_create",
  projectId: "project_01",
  purpose: "The Project at a glance.",
  slug: "home",
  title: "Home",
};
const patchInput = {
  commandId: "command_patch",
  ops: [
    {
      blockId: "blk_intro",
      body: { text: "Ships Pages v1." },
      expectedRevision: "1",
      op: "block.set",
      type: "markdown",
    },
  ],
  pageId: "page_01",
  projectId: "project_01",
} as const;
const applied = {
  ...written("project.page.patch", "command_patch", "2"),
  blockIds: ["blk_intro"],
  outcome: "applied",
};
const conflict = {
  code: "page_revision_conflict",
  conflicts: [
    {
      blockId: "blk_intro",
      changedBy: actor,
      current: { ...block, revision: "2" },
      diff: ["body.text"],
      expectedRevision: "1",
    },
  ],
  method: "project.page.patch",
  outcome: "conflict",
  pageId: "page_01",
  pageRevision: "3",
};
const archiveInput = {
  commandId: "command_archive",
  expectedRevision: "2",
  pageId: "page_01",
  projectId: "project_01",
};
const restoreInput = {
  ...archiveInput,
  commandId: "command_restore",
  toRevision: "1",
};
const reorderInput = {
  commandId: "command_reorder",
  expectedOrderRevision: "0",
  pageIds: ["page_01"],
  projectId: "project_01",
};
const reordered = {
  commandId: "command_reorder",
  delivery: "new",
  method: "project.page.reorder",
  orderRevision: "1",
  pageIds: ["page_01"],
  projectId: "project_01",
  receipt: receipt(
    { commandId: "command_reorder", method: "project.page.reorder" },
    "1",
    {
      id: "project_01",
      type: "project_page_order",
    },
  ),
};
const listed = {
  method: "project.page.list",
  orderRevision: "0",
  pages: [summary],
  projectId: "project_01",
};
const shown = {
  method: "project.page.show",
  page: page("1"),
  schema: "maia.page/v1",
  summary: "Home page of this Project: The Project at a glance.",
};
const history = {
  entries: [
    {
      actor,
      at,
      blockIds: ["blk_intro"],
      diffSummary: "created with 1 block",
      operation: "project.create",
      revision: "1",
    },
  ],
  method: "project.page.history",
  pageId: "page_01",
};

void test("project page SDK maps every operation to its method and back", async () => {
  const seen: unknown[] = [];
  const calls = [
    [
      await clientFor(listed, seen).listProjectPages(
        { projectId: "project_01" },
        options,
      ),
      listed,
    ],
    [
      await clientFor(shown, seen).showProjectPage(
        { projectId: "project_01", slug: "home" },
        options,
      ),
      shown,
    ],
    [
      await clientFor(history, seen).listProjectPageHistory(
        { pageId: "page_01", projectId: "project_01" },
        options,
      ),
      history,
    ],
    [
      await clientFor(
        written("project.page.create", "command_create", "1"),
        seen,
      ).createProjectPage(createInput, options),
      written("project.page.create", "command_create", "1"),
    ],
    [
      await clientFor(applied, seen).patchProjectPage(patchInput, options),
      applied,
    ],
    [
      await clientFor(reordered, seen).reorderProjectPages(
        reorderInput,
        options,
      ),
      reordered,
    ],
    [
      await clientFor(
        written("project.page.archive", "command_archive", "3"),
        seen,
      ).archiveProjectPage(archiveInput, options),
      written("project.page.archive", "command_archive", "3"),
    ],
    [
      await clientFor(
        written("project.page.restore", "command_restore", "3"),
        seen,
      ).restoreProjectPage(restoreInput, options),
      written("project.page.restore", "command_restore", "3"),
    ],
  ] as const;
  calls.forEach(([actual, expected]) => {
    assert.deepEqual(actual, expected);
  });
  assert.deepEqual(
    seen.map((payload) =>
      typeof payload === "object" && payload !== null && "method" in payload
        ? payload.method
        : undefined,
    ),
    [
      "project.page.list",
      "project.page.show",
      "project.page.history",
      "project.page.create",
      "project.page.patch",
      "project.page.reorder",
      "project.page.archive",
      "project.page.restore",
    ],
  );
});

void test("project page SDK returns a patch conflict as a typed result", async () => {
  const result = await clientFor(conflict).patchProjectPage(
    patchInput,
    options,
  );
  assert.equal(result.outcome, "conflict");
  assert.deepEqual(result, conflict);
});

void test("project page SDK treats a mismatched write echo as an unknown outcome", async () => {
  await assert.rejects(
    clientFor(applied).patchProjectPage(
      { ...patchInput, pageId: "page_02" },
      options,
    ),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(
      written("project.page.archive", "command_archive", "3"),
    ).archiveProjectPage({ ...archiveInput, expectedRevision: "1" }, options),
    isOutcomeUnknown,
  );
  await assert.rejects(
    clientFor(reordered).reorderProjectPages(
      { ...reorderInput, pageIds: ["page_02"] },
      options,
    ),
    isOutcomeUnknown,
  );
});

void test("project page SDK refuses a read that answers another Page or Project", async () => {
  await assert.rejects(
    clientFor(shown).showProjectPage(
      { projectId: "project_01", slug: "release" },
      options,
    ),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(listed).listProjectPages({ projectId: "project_02" }, options),
    isInvalidResponse,
  );
  await assert.rejects(
    clientFor(history).listProjectPageHistory(
      { pageId: "page_02", projectId: "project_01" },
      options,
    ),
    isInvalidResponse,
  );
});
