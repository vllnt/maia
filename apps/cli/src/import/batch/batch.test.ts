import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { ADOPTION_REFUSED_ERROR_CODE } from "@maiaos/sdk";
import { Effect } from "effect";
import type * as SecureRandom from "effect/crypto/SecureRandom";

import {
  type ConfirmAdopt,
  confirmImport,
  firstFailure,
  type ImportPlan,
  type PreviewAdopt,
  previewImport,
  previewOutputBytes,
  readImportPlan,
} from "./batch.js";
import {
  type ManifestEntry,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ENTRIES,
  parseManifest,
} from "./manifest.js";

const at = "2026-10-02T00:00:00.000Z";
const later = "2026-10-02T00:15:00.000Z";
const digest = `sha256:${"a".repeat(64)}`;
const previewIdOf = (n: number) => `adopt_${String(n).padStart(43, "p")}`;

const entry = (index: number, extra: object = {}) => ({
  harness: "claude-code",
  nativeId: `native${String(index)}`,
  workspaceId: "workspace_1",
  ...extra,
});
const manifestOf = (entries: readonly object[]) =>
  Effect.runSync(parseManifest(JSON.stringify({ entries })));

const run = <T>(
  program: Effect.Effect<T, unknown, SecureRandom.SecureRandom>,
) => Effect.runPromise(program.pipe(Effect.provide(NodeCrypto.layer)));

const previewing =
  (answers: Record<string, unknown>, seen: string[] = []): PreviewAdopt =>
  (input) =>
    Effect.sync(() => {
      seen.push(input.commandId);
      const answer = answers[input.nativeId];
      if (answer !== undefined) return answer as never;
      return {
        ok: true,
        value: {
          commandId: input.commandId,
          connectionId: "connection_1",
          executor: input.executor,
          expiresAt: later,
          ...(input.hostAuthority === true ? { hostAuthority: true } : {}),
          inputDigest: digest,
          issuedAt: at,
          nativeId: input.nativeId,
          ...(input.permission === undefined
            ? {}
            : { permission: input.permission }),
          ...(input.labels === undefined ? {} : { labels: input.labels }),
          ...(input.role === undefined ? {} : { role: input.role }),
          ...(input.title === undefined ? {} : { title: input.title }),
          previewId: previewIdOf(Number(input.nativeId.slice(6))),
          workingDirectory: "/work/repo",
          workspaceId: input.workspaceId,
        },
      } as never;
    });

const failure = (code: string, message: string) => ({
  error: { code, message, retryable: false },
  ok: false,
});

const indexOfPreview = (id: string) =>
  Number(id.replace(/^adopt_p*/u, "") || "0");

const confirmed = (id: string, extra: object = {}) => ({
  ok: true,
  value: {
    adoption: {
      connectionId: "connection_1",
      executor: "claude-code",
      nativeId: `native${String(indexOfPreview(id))}`,
    },
    commandId: `command_${String(indexOfPreview(id))}`,
    delivery: "new",
    inputDigest: digest,
    receipt: { receiptId: `receipt-${id.slice(-3)}` },
    session: { id: `session-${id.slice(-3)}` },
    ...extra,
  },
});

const confirming =
  (answers: Record<string, unknown>): ConfirmAdopt =>
  ({ previewId }) =>
    Effect.sync(() => (answers[previewId] ?? confirmed(previewId)) as never);

void test("previews each entry once with its own command ID and keeps the Node's answer", async () => {
  const seen: string[] = [];
  const plan = await run(
    previewImport(
      manifestOf([entry(1), entry(2), entry(3), entry(4)]),
      previewing(
        {
          native2: {
            ok: true,
            value: {
              alreadyAdopted: { sessionId: "session_held" },
              executor: "claude-code",
              method: "session.adopt.preview",
              nativeId: "native2",
            },
          },
          native3: failure("adoption_refused", "The session is running."),
        },
        seen,
      ),
    ),
  );
  assert.deepEqual(
    plan.entries.map((item) => item.outcome),
    ["adopt", "skipped", "refused", "adopt"],
  );
  assert.deepEqual(plan.entries[1], {
    harness: "claude-code",
    index: 1,
    nativeId: "native2",
    outcome: "skipped",
    sessionId: "session_held",
  });
  assert.equal(seen.length, 4);
  assert.equal(new Set(seen).size, 4);
  const again: string[] = [];
  await run(previewImport(manifestOf([entry(1)]), previewing({}, again)));
  assert.ok(!seen.includes(again[0] ?? ""), "a new run mints fresh IDs");
});

void test("an entry's title, labels and role reach the preview and the plan", async () => {
  const sent: object[] = [];
  const metadata = {
    labels: { lane: "import", owner: "alice" },
    role: "orchestrator",
    title: "Import lead",
  };
  const plan = await run(
    previewImport(
      manifestOf([entry(1, { hostAuthority: {}, ...metadata })]),
      (input) => {
        sent.push(input);
        return previewing({})(input);
      },
    ),
  );
  assert.deepEqual(
    sent.map((request) => ({
      labels: (request as { labels?: object }).labels,
      role: (request as { role?: string }).role,
      title: (request as { title?: string }).title,
    })),
    [metadata],
  );
  assert.deepEqual(
    readImportPlan(JSON.parse(JSON.stringify(plan)) as object),
    plan,
  );
  assert.deepEqual(
    {
      labels: (plan.entries[0] as { labels?: object }).labels,
      role: (plan.entries[0] as { role?: string }).role,
      title: (plan.entries[0] as { title?: string }).title,
    },
    metadata,
  );
});

void test("a manifest rejects a bad title, label or role and an orchestrator without an owner", () => {
  const invalid = [
    { title: "" },
    { title: "x".repeat(81) },
    { labels: Object.fromEntries([["bad key", "v"]]) },
    { labels: { owner: 1 } },
    { role: "admin" },
    { role: "orchestrator" },
    { labels: { lane: "import" }, role: "orchestrator" },
  ];
  invalid.forEach((extra) => {
    assert.throws(
      () => manifestOf([entry(1, extra)]),
      /is invalid/u,
      JSON.stringify(extra),
    );
  });
});

void test("a piped plan with a bad role is invalid", async () => {
  const plan = await run(
    previewImport(manifestOf([entry(1, { role: "worker" })]), previewing({})),
  );
  assert.throws(
    () =>
      readImportPlan({
        ...plan,
        entries: [{ ...plan.entries[0], role: "admin" }],
      }),
    /piped preview is invalid/u,
  );
});

const adoptPlan = (count: number): ImportPlan => ({
  entries: Array.from({ length: count }, (_, index) => ({
    commandId: `command_${String(index)}`,
    connectionId: "connection_1",
    expiresAt: later,
    harness: "claude-code" as const,
    index,
    inputDigest: digest,
    nativeId: `native${String(index)}`,
    outcome: "adopt" as const,
    previewId: previewIdOf(index),
    workingDirectory: "/work/repo",
    workspaceId: "workspace_1",
  })),
  method: "session.import.preview",
});

void test("confirms exactly the saved previews and reports each receipt", async () => {
  const result = await run(confirmImport(adoptPlan(2), confirming({})));
  assert.deepEqual(
    result.entries.map((item) => item.outcome),
    ["adopted", "adopted"],
  );
  assert.equal(firstFailure(result) === undefined, true);
});

void test("a rerun after success adopts nothing: lost claims become skips", async () => {
  const lost = failure(
    "already_adopted",
    "Another Maia Session already adopted it.",
  );
  const result = await run(
    confirmImport(
      adoptPlan(2),
      confirming({ [previewIdOf(0)]: lost, [previewIdOf(1)]: lost }),
    ),
  );
  assert.deepEqual(
    result.entries.map((item) => item.outcome),
    ["skipped", "skipped"],
  );
  assert.equal(firstFailure(result) === undefined, true);
});

void test("a partial failure leaves the other entries adopted", async () => {
  const result = await run(
    confirmImport(
      adoptPlan(3),
      confirming({
        [previewIdOf(1)]: failure(
          "storage_conflict",
          "The preview expired; preview again.",
        ),
      }),
    ),
  );
  assert.deepEqual(
    result.entries.map((item) => item.outcome),
    ["adopted", "refused", "adopted"],
  );
  assert.equal(firstFailure(result)?.code, ADOPTION_REFUSED_ERROR_CODE);
  assert.match(firstFailure(result)?.message ?? "", /storage_conflict/u);
});

void test("a lost acknowledgement stops the rest and names the command to reconcile", async () => {
  const result = await run(
    confirmImport(
      adoptPlan(3),
      confirming({
        [previewIdOf(1)]: failure("outcome_unknown", "No answer arrived."),
      }),
    ),
  );
  assert.deepEqual(
    result.entries.map((item) => item.outcome),
    ["adopted", "unknown", "not-attempted"],
  );
  const unknown = result.entries[1];
  assert.ok(unknown?.outcome === "unknown");
  assert.match(unknown.reason, /receipt show command_1/u);
  assert.equal(firstFailure(result)?.code, "outcome_unknown");
  assert.match(firstFailure(result)?.message ?? "", /receipt show command_1/u);
});

void test("carries a preview's skips and refusals into the result", async () => {
  const plan: ImportPlan = {
    entries: [
      {
        harness: "codex-cli",
        index: 0,
        nativeId: "a",
        outcome: "skipped",
        sessionId: "session_1",
      },
      {
        harness: "codex-cli",
        index: 1,
        nativeId: "b",
        outcome: "refused",
        reason: "no",
      },
    ],
    method: "session.import.preview",
  };
  const result = await run(confirmImport(plan, confirming({})));
  assert.deepEqual(
    result.entries.map((item) => item.outcome),
    ["skipped", "refused"],
  );
});

void test("rejects a piped artifact that is not a session import preview", () => {
  assert.throws(() => readImportPlan({ method: "session.adopt.preview" }));
  assert.throws(() =>
    readImportPlan({ entries: [], method: "session.import.preview" }),
  );
  assert.deepEqual(readImportPlan(adoptPlan(1)), adoptPlan(1));
});

void test("a full import fits the 64 KiB preview bound", async () => {
  const entries = manifestOf(
    Array.from({ length: MAX_IMPORT_ENTRIES }, (_, index) => entry(index)),
  );
  const refusing = previewing(
    Object.fromEntries(
      entries.map((item) => [
        item.nativeId,
        failure("adoption_refused", "x".repeat(400)),
      ]),
    ),
  );
  const plan = await run(previewImport(entries, refusing));
  assert.ok(JSON.stringify(plan).length < 64 * 1024);
  const adopt = await run(previewImport(entries, previewing({})));
  assert.ok(JSON.stringify(adopt).length < 64 * 1024);
});

void test("reads a manifest whole before any preview", () => {
  const parsed = manifestOf([
    entry(1, {
      attestEnded: true,
      hostAuthority: { permission: "plan" },
    }),
    entry(2, { harness: "codex-cli", hostAuthority: {} }),
  ]);
  assert.deepEqual(parsed[0]?.request, {
    attestEnded: true,
    executor: "claude-code",
    hostAuthority: true,
    nativeId: "native1",
    permission: "plan",
    workspaceId: "workspace_1",
  });
  assert.equal(parsed[1]?.request.hostAuthority, true);
  const bad: [string, object[]][] = [
    ["a missing harness", [{ nativeId: "a", workspaceId: "w" }]],
    ["an unknown field", [entry(1, { cwd: "/x" })]],
    ["a duplicate identity", [entry(1), entry(1)]],
    ["a permission without host authority", [entry(1, { permission: "plan" })]],
    [
      "too many entries",
      Array.from({ length: 65 }, (_, index) => entry(index)),
    ],
    ["no entries", []],
  ];
  bad.forEach(([name, entries]) => {
    assert.throws(() => manifestOf(entries), Error, name);
  });
  assert.throws(() => Effect.runSync(parseManifest("{")));
  assert.throws(() => Effect.runSync(parseManifest("[]")));
});

void test("a manifest entry keeps its file order and index", () => {
  const parsed: readonly ManifestEntry[] = manifestOf([entry(9), entry(3)]);
  assert.deepEqual(
    parsed.map((item) => [item.index, item.nativeId]),
    [
      [0, "native9"],
      [1, "native3"],
    ],
  );
});

void test("reads the manifest file the leaf names", async (context) => {
  const directory = await mkdtemp(join(tmpdir(), "maia-import-"));
  context.after(async () => {
    await rm(directory, { force: true, recursive: true });
  });
  const file = join(directory, "sessions.json");
  await writeFile(file, JSON.stringify({ entries: [entry(1)] }));
  const { readManifestFile } = await import("./manifest.js");
  const text = await Effect.runPromise(readManifestFile(file));
  assert.equal(Effect.runSync(parseManifest(text)).length, 1);
  await assert.rejects(Effect.runPromise(readManifestFile(directory)));
});

void test("keeps each entry's authority in the preview", async () => {
  const plan = await run(
    previewImport(
      manifestOf([
        entry(1),
        entry(2, { hostAuthority: { permission: "plan" } }),
      ]),
      previewing({}),
    ),
  );
  const [plain, host] = plan.entries;
  assert.ok(plain?.outcome === "adopt" && host?.outcome === "adopt");
  assert.equal(plain.workspaceId, "workspace_1");
  assert.equal(plain.connectionId, "connection_1");
  assert.equal(plain.workingDirectory, "/work/repo");
  assert.equal(plain.hostAuthority, undefined);
  assert.equal(host.hostAuthority, true);
  assert.equal(host.permission, "plan");
  assert.deepEqual(readImportPlan(plan), plan);
});

void test("stops on a confirmation that answers a different adoption than its preview", async () => {
  const cases: [string, object][] = [
    ["command ID", { commandId: "command_other" }],
    ["input digest", { inputDigest: `sha256:${"b".repeat(64)}` }],
    [
      "executor",
      {
        adoption: {
          connectionId: "connection_1",
          executor: "codex-cli",
          nativeId: "native0",
        },
      },
    ],
    [
      "native ID",
      {
        adoption: {
          connectionId: "connection_1",
          executor: "claude-code",
          nativeId: "other",
        },
      },
    ],
    [
      "connection",
      {
        adoption: {
          connectionId: "connection_2",
          executor: "claude-code",
          nativeId: "native0",
        },
      },
    ],
  ];
  const checks = cases.map(async ([name, extra]) => {
    const result = await run(
      confirmImport(
        adoptPlan(2),
        confirming({ [previewIdOf(0)]: confirmed(previewIdOf(0), extra) }),
      ),
    );
    assert.deepEqual(
      result.entries.map((item) => item.outcome),
      ["unknown", "not-attempted"],
      name,
    );
    const first = result.entries[0];
    assert.ok(first?.outcome === "unknown", name);
    assert.match(first.reason, new RegExp(name, "u"));
    assert.match(first.reason, /receipt show command_0/u);
    assert.equal(firstFailure(result) === undefined, false, name);
  });
  await Promise.all(checks);
});

const padded = (pad: number) =>
  previewing({
    native1: {
      ok: true,
      value: {
        commandId: "command_1",
        connectionId: "connection_1",
        expiresAt: later,
        inputDigest: digest,
        previewId: previewIdOf(1),
        workingDirectory: "x".repeat(pad),
        workspaceId: "workspace_1",
      },
    },
  });

void test("measures the preview output with its envelope and newline", async () => {
  const entries = manifestOf([entry(1)]);
  const bare = await run(previewImport(entries, padded(0)));
  const envelope =
    previewOutputBytes(bare) -
    new TextEncoder().encode(JSON.stringify(bare)).length;
  assert.ok(envelope > 0, "the output is larger than the plan");
  const innerFits = MAX_IMPORT_BYTES - envelope + 1;
  const base = new TextEncoder().encode(JSON.stringify(bare)).length;
  await assert.rejects(
    run(previewImport(entries, padded(innerFits - base))),
    /exceeds 65536 bytes/u,
  );
  const fits = await run(
    previewImport(entries, padded(MAX_IMPORT_BYTES - envelope - base)),
  );
  assert.equal(previewOutputBytes(fits), MAX_IMPORT_BYTES);
});

void test("bounds the manifest and the artifact by UTF-8 bytes", async (context) => {
  const wide = "é".repeat(2000);
  const entries = manifestOf([entry(1)]);
  const crowded = previewing({
    native1: {
      ok: true,
      value: {
        commandId: "command_1",
        connectionId: "connection_1",
        expiresAt: later,
        inputDigest: digest,
        previewId: previewIdOf(1),
        workingDirectory: wide.repeat(1),
        workspaceId: "workspace_1",
      },
    },
  });
  const plan = await run(previewImport(entries, crowded));
  assert.ok(
    new TextEncoder().encode(JSON.stringify(plan)).length > wide.length,
    "multi-byte text counts in bytes, not characters",
  );
  const many = manifestOf(
    Array.from({ length: MAX_IMPORT_ENTRIES }, (_, index) => entry(index)),
  );
  const heavy = previewing(
    Object.fromEntries(
      many.map((item) => [
        item.nativeId,
        {
          ok: true,
          value: {
            commandId: "command_1",
            connectionId: "connection_1",
            expiresAt: later,
            inputDigest: digest,
            previewId: previewIdOf(1),
            workingDirectory: `/${"é".repeat(600)}`,
            workspaceId: "workspace_1",
          },
        },
      ]),
    ),
  );
  await assert.rejects(run(previewImport(many, heavy)), /exceeds 65536 bytes/u);
  const directory = await mkdtemp(join(tmpdir(), "maia-import-"));
  context.after(async () => {
    await rm(directory, { force: true, recursive: true });
  });
  const file = join(directory, "big.json");
  await writeFile(file, JSON.stringify({ pad: "é".repeat(33_000) }));
  const { readManifestFile } = await import("./manifest.js");
  await assert.rejects(
    Effect.runPromise(readManifestFile(file)),
    /at most 65536 bytes/u,
  );
});
