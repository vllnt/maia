import assert from "node:assert/strict";
import test from "node:test";

import { MAIA_PROTOCOL_VERSION } from "@maiaos/protocol";
import { Effect } from "effect";

import {
  createLocalNodeClient,
  MaiaClientError,
  mergeProjectLinks,
} from "../index.js";

const at = "2026-12-01T12:00:00.000Z";
const digest = `sha256:${"c".repeat(64)}`;
const linkId = `link_${"a".repeat(32)}`;
const scope = {
  containerId: "container_main",
  projectId: "project_0123456789abcdef",
} as const;
const target = {
  host: "github.com",
  kind: "repo",
  repository: "example-org/app",
} as const;
const record = {
  ...scope,
  actorId: "actor_local_user",
  createdAt: at,
  linkId,
  revision: "1",
  schemaVersion: "maia.project-link/v1",
  state: "active",
  target,
  updatedAt: at,
} as const;
const change = { kind: "link", target } as const;
const previewInput = { ...scope, change, commandId: "command_01" } as const;
const confirmation = { inputDigest: digest, proof: "q".repeat(43) } as const;
const previewResult = {
  ...previewInput,
  ...confirmation,
  actorId: "actor_local_user",
  expiresAt: "2026-12-01T12:00:30.000Z",
  issuedAt: at,
  method: "project.links.change.preview",
} as const;
const confirmInput = { ...previewInput, ...confirmation } as const;
const confirmResult = {
  actorId: "actor_local_user",
  commandId: "command_01",
  delivery: "new",
  inputDigest: digest,
  kind: "link",
  link: record,
  method: "project.links.change.confirm",
  receipt: {
    actorId: "actor_local_user",
    aggregateRevision: "1",
    commandId: "command_01",
    createdAt: at,
    eventCursor: "3",
    method: "project.links.change.confirm",
    receiptId: "receipt_01",
    schemaVersion: 1,
    state: "succeeded",
    target: { id: linkId, type: "project_link" },
    updatedAt: at,
  },
} as const;
const listResult = {
  ...scope,
  items: [record],
  method: "project.links.list",
} as const;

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

void test("Project links SDK maps list, preview and confirm losslessly", async () => {
  const seen: unknown[] = [];
  assert.deepEqual(
    await clientFor(listResult, seen).listProjectLinks(scope, options),
    listResult,
  );
  assert.deepEqual(
    await clientFor(previewResult, seen).previewProjectLinkChange(
      previewInput,
      options,
    ),
    previewResult,
  );
  assert.deepEqual(
    await clientFor(confirmResult, seen).confirmProjectLinkChange(
      confirmInput,
      options,
    ),
    confirmResult,
  );
  assert.deepEqual(seen, [
    { method: "project.links.list", parameters: scope },
    { method: "project.links.change.preview", parameters: previewInput },
    { method: "project.links.change.confirm", parameters: confirmInput },
  ]);
});

void test("an answer for another Project or target is refused", async () => {
  await assert.rejects(
    clientFor({
      ...listResult,
      items: [],
      projectId: "project_other",
    }).listProjectLinks(scope, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
  await assert.rejects(
    clientFor({
      ...confirmResult,
      link: {
        ...record,
        target: { ...target, repository: "example-org/other" },
      },
    }).confirmProjectLinkChange(confirmInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "outcome_unknown",
  );
  await assert.rejects(
    clientFor({
      ...previewResult,
      commandId: "command_02",
    }).previewProjectLinkChange(previewInput, options),
    (error) =>
      error instanceof MaiaClientError && error.code === "invalid_response",
  );
});

void test("merging keeps one tag per repository and one per folder on its own Node", () => {
  const folder = (id: string) => ({
    ...record,
    linkId: `link_${id.repeat(32)}`,
    target: { kind: "folder", path: "/srv/work" } as const,
  });
  const otherRepo = {
    ...record,
    linkId: `link_${"b".repeat(32)}`,
    target: { ...target, repository: "Example-Org/App" },
  };
  const tags = mergeProjectLinks([
    { node: "laptop", result: { ...listResult, items: [record, folder("c")] } },
    {
      node: "server",
      result: { ...listResult, items: [folder("d"), otherRepo] },
    },
  ]);
  assert.deepEqual(
    tags.map((tag) => tag.key),
    [
      "repo:github.com/example-org/app",
      "folder:laptop:/srv/work",
      "folder:server:/srv/work",
    ],
  );
  const [repo] = tags;
  assert.equal(repo?.kind, "repo");
  assert.deepEqual(
    repo?.kind === "repo" ? repo.holders.map(({ node }) => node) : [],
    ["laptop", "server"],
  );
  assert.deepEqual(mergeProjectLinks([]), []);
  assert.throws(() =>
    mergeProjectLinks([
      { node: "laptop", result: listResult },
      {
        node: "server",
        result: { ...listResult, items: [], projectId: "project_other" },
      },
    ]),
  );
});
