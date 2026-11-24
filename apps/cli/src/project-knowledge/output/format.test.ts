import assert from "node:assert/strict";
import test from "node:test";

import type {
  ProjectKnowledgeAddCommitResult,
  ProjectKnowledgeAddPreviewResult,
  ProjectKnowledgeListResult,
  ProjectKnowledgeRemoveConfirmResult,
  ProjectKnowledgeRemovePreviewResult,
} from "@maiaos/sdk";

import { formatProjectKnowledgeResult } from "./index.js";

const at = "2026-10-02T12:00:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const inputDigest = `sha256:${"b".repeat(64)}`;
const proof = "p".repeat(43);
const validUntil = "2026-10-02T12:00:30.000Z";

const listed: ProjectKnowledgeListResult = {
  fileCount: 2,
  files: [
    { bytes: 5, path: "docs/a.md", sha256: digest, updatedAt: at },
    { bytes: 0, path: "b.md", sha256: digest, updatedAt: at },
  ],
  inContext: true,
  method: "project.knowledge.list",
  projectId: "project_01",
  revision: "3",
  totalBytes: 5,
};

const addPreview: ProjectKnowledgeAddPreviewResult = {
  actorId: "actor_01",
  commandId: "command_01",
  expectedRevision: "3",
  fileCount: 3,
  files: [{ bytes: 5, path: "docs/a.md", sha256: digest }],
  inputDigest,
  method: "project.knowledge.add.preview",
  projectId: "project_01",
  proof,
  replaced: 1,
  totalBytes: 9,
  validUntil,
};

const removePreview: ProjectKnowledgeRemovePreviewResult = {
  actorId: "actor_01",
  commandId: "command_02",
  expectedRevision: "3",
  fileCount: 1,
  inputDigest,
  method: "project.knowledge.remove.preview",
  paths: ["docs/a.md", "b.md"],
  projectId: "project_01",
  proof,
  totalBytes: 4,
  validUntil,
};

const receipt = {
  actorId: "actor_01",
  aggregateRevision: "4",
  commandId: "command_01",
  createdAt: at,
  eventCursor: "9",
  method: "project.knowledge.add.commit",
  receiptId: "receipt_01",
  schemaVersion: 1,
  state: "succeeded",
  target: { id: "project_01", type: "project-knowledge" },
  updatedAt: at,
} as const;

const committed: ProjectKnowledgeAddCommitResult = {
  actorId: "actor_01",
  added: 2,
  commandId: "command_01",
  delivery: "new",
  expectedRevision: "3",
  fileCount: 3,
  method: "project.knowledge.add.commit",
  projectId: "project_01",
  receipt,
  replaced: 1,
  revision: "4",
  totalBytes: 9,
};

const removed: ProjectKnowledgeRemoveConfirmResult = {
  actorId: "actor_01",
  commandId: "command_02",
  delivery: "duplicate",
  expectedRevision: "3",
  fileCount: 1,
  inputDigest,
  method: "project.knowledge.remove.confirm",
  projectId: "project_01",
  receipt: { ...receipt, method: "project.knowledge.remove.confirm" },
  removed: 2,
  revision: "4",
  totalBytes: 4,
};

const format = (
  result: Parameters<typeof formatProjectKnowledgeResult>[0]["result"],
) => formatProjectKnowledgeResult({ command: result.method, result });

void test("a list is one summary line, then one line per file", () => {
  assert.equal(
    format(listed),
    "project_01\trevision=3\tfiles=2\tbytes=5\tinContext=yes\n" +
      `docs/a.md\t5\t${digest}\t${at}\n` +
      `b.md\t0\t${digest}\t${at}\n`,
  );
  assert.match(
    format({ ...listed, inContext: false }),
    /^project_01\trevision=3\tfiles=2\tbytes=5\tinContext=no\n/u,
  );
});

void test("an add preview names what the set holds after it, the command to reconcile and the expiry, never the proof", () => {
  const text = format(addPreview);
  assert.equal(
    text,
    "project_01\tadd\trevision=3\treplaces=1\tafter:files=3,bytes=9\tcommand=command_01\texpires=2026-10-02T12:00:30.000Z\n" +
      `docs/a.md\t5\t${digest}\n`,
  );
  assert.equal(text.includes(proof), false);
});

void test("a removal preview lists the paths it would delete, never the proof", () => {
  const text = format(removePreview);
  assert.equal(
    text,
    "project_01\tremove\trevision=3\tafter:files=1,bytes=4\tcommand=command_02\texpires=2026-10-02T12:00:30.000Z\n" +
      "docs/a.md\nb.md\n",
  );
  assert.equal(text.includes(proof), false);
});

void test("a committed add and a confirmed removal end in their receipt and delivery", () => {
  assert.equal(
    format(committed),
    "project_01\tadded=2\treplaced=1\trevision=4\tfiles=3\tbytes=9\treceipt_01\tnew\n",
  );
  assert.equal(
    format(removed),
    "project_01\tremoved=2\trevision=4\tfiles=1\tbytes=4\treceipt_01\tduplicate\n",
  );
});
