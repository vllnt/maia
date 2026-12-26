import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ExecutorRegistry } from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { executeSessionRequest } from "../../session/index.js";
import { PREVIEW_TTL_MS } from "../../session/preview-proof/index.js";
import {
  steerUnsupported,
  vendorExecutorRegistry,
} from "../../testing/fake-runtimes/index.js";
import { type DiscoveryRequest, executeDiscoveryRequest } from "../index.js";
import {
  writeClaudePidRecord,
  writeClaudeSession,
} from "../testing/fixtures.js";
import {
  createSystemDefaultConnection,
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "../testing/harness.js";

const ended = "0a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const live = "1a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const elsewhere = "2a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
/** Recorded in the linked worktree, which no Workspace has as its primary checkout. */
const unplaced = "3a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const doubled = "4a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const expiring = "5a1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
let harness: DiscoveryHarness;
let workspaceId = "";
let sequence = 0;
let livePath = "";

const run = (request: DiscoveryRequest) =>
  Effect.runPromise(executeDiscoveryRequest(harness.services, request));
const fail = (request: DiscoveryRequest): Promise<NodeRuntimeError> =>
  Effect.runPromise(
    Effect.flip(executeDiscoveryRequest(harness.services, request)),
  );

type Attach = {
  readonly attach?: true;
  readonly commandId?: string;
  readonly cwd?: string;
  readonly workspaceId?: string;
};

const ATTACH: Attach = { attach: true };

const attachPreview = (
  nativeId: string,
  extra: Attach = ATTACH,
): DiscoveryRequest => {
  sequence += 1;
  return {
    method: "session.adopt.preview",
    parameters: {
      commandId: `command_attach_${String(sequence)}`,
      executor: "claude-code",
      nativeId,
      ...extra,
    },
  };
};

const previewed = async (request: DiscoveryRequest) => {
  const result = await run(request);
  if (result.method !== "session.adopt.preview" || "alreadyAdopted" in result)
    throw new Error("method");
  return result;
};

const attached = async (nativeId: string, extra?: Attach) => {
  const preview = await previewed(attachPreview(nativeId, extra));
  const result = await run({
    method: "session.adopt.confirm",
    parameters: { previewId: preview.previewId },
  });
  if (result.method !== "session.adopt.confirm") throw new Error("method");
  return result;
};

const detachPreview = async (sessionId: string, commandId: string) => {
  const result = await run({
    method: "session.detach.preview",
    parameters: { commandId, sessionId },
  });
  if (result.method !== "session.detach.preview") throw new Error("method");
  return result;
};

type DetachPreview = Awaited<ReturnType<typeof detachPreview>>;

const detachConfirm = ({
  attachment: _attachment,
  method: _method,
  ...parameters
}: DetachPreview): DiscoveryRequest => ({
  method: "session.detach.confirm",
  parameters,
});

/** The store, read beside the Node: what a claim and its history hold. */
const rows = (sql: string, ...values: readonly string[]) => {
  const database = new DatabaseSync(join(harness.root, "node", "maia.sqlite"));
  const found = database.prepare(sql).all(...values);
  database.close();
  return found;
};

const claimOf = (sessionId: string) =>
  rows(
    "SELECT native_id AS nativeId, writer FROM session_adoptions WHERE session_id = ?",
    sessionId,
  );

const attachmentEvents = (sessionId: string) =>
  rows(
    `SELECT event_type AS kind, payload_json AS payload FROM domain_events
     WHERE aggregate_type = 'session-attachment' AND aggregate_id = ?
     ORDER BY aggregate_sequence`,
    sessionId,
  ).map(({ kind, payload }) => ({
    kind,
    payload: JSON.parse(String(payload)) as unknown,
  }));

const setActivation = (sessionId: string, status: string) => {
  const database = new DatabaseSync(join(harness.root, "node", "maia.sqlite"));
  database
    .prepare(
      "UPDATE session_runtime_activations SET status = ? WHERE session_id = ?",
    )
    .run(status, sessionId);
  database.close();
};

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("A refusal never inspects a repository."),
  revalidate: () => Effect.void,
});

/** Executors that count launches, so a refusal is provably a launch of none. */
const countingExecutors = (launches: Ref.Ref<number>): ExecutorRegistry =>
  vendorExecutorRegistry({
    activateSession: () => Ref.update(launches, (count) => count + 1),
    interruptRunningTurn: () => Effect.die("No turn is live."),
    observeSessions: Effect.succeed([]),
    steerRunningTurn: steerUnsupported,
    stopSession: () => Effect.succeed(true),
    wakeSession: () => Effect.void,
  });

/** A person resumes the Session; the answer is its state after the activation boundary ran. */
const resume = async (sessionId: string, commandId: string) => {
  const before = await Effect.runPromise(
    harness.database.showSession(sessionId),
  );
  const launches = await Effect.runPromise(Ref.make(0));
  await Effect.runPromise(
    executeSessionRequest(
      {
        database: harness.database,
        executors: countingExecutors(launches),
        inspector,
        runtime: { maiaVersion: "0.0.0-test", runtimeDirectory: harness.root },
      },
      {
        method: "session.resume",
        parameters: {
          commandId,
          expectedRevision: before.session.revision,
          sessionId,
        },
      },
    ),
  );
  const shown = await Effect.runPromise(
    harness.database.showSession(sessionId),
  );
  return {
    launches: await Effect.runPromise(Ref.get(launches)),
    shown: JSON.stringify(shown),
    state: shown.session.state,
  };
};

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
  vi.stubEnv("CLAUDE_CONFIG_DIR", harness.claudeRoot);
  const [, written] = await Promise.all(
    [
      { cwd: harness.repository, sessionId: ended },
      { cwd: harness.repository, sessionId: live },
      { cwd: harness.repository, sessionId: elsewhere },
      { cwd: harness.worktree, sessionId: unplaced },
      { cwd: harness.repository, sessionId: doubled },
      { cwd: harness.repository, sessionId: expiring },
    ].map((session) =>
      writeClaudeSession(harness.claudeRoot, {
        ...session,
        modifiedAt: hourAgo,
        prompt: "Prompt",
      }),
    ),
  );
  livePath = written ?? "";
  await writeClaudePidRecord(harness.claudeRoot, 4242, live);
  const registered = await Effect.runPromise(
    harness.register({
      commandId: "command_register_app",
      expectedRevision: "0",
      name: "App",
      rootPath: harness.repository,
    }),
  );
  workspaceId = registered.workspace.id;
  await createSystemDefaultConnection(
    harness.database,
    "claude-code",
    registered.project.id,
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await harness.release();
});

describe("session attach", () => {
  it("attaches a session another driver runs read-only, by its runtime and native id alone", async () => {
    const refused = await fail(attachPreview(live, { workspaceId }));
    expect(refused.code).toBe("adoption_refused");
    const preview = await previewed(attachPreview(live));
    expect(preview).toMatchObject({
      liveness: "live",
      workingDirectory: harness.repository,
      workspaceId,
      writer: "external",
    });
    const before = await readFile(livePath);
    const result = await attached(live);
    expect(result.adoption).toMatchObject({
      nativeId: live,
      writer: "external",
    });
    expect(result.session.state).toBe("stopped");
    expect(claimOf(result.session.id)).toEqual([
      { nativeId: live, writer: "external" },
    ]);
    expect(attachmentEvents(result.session.id)).toEqual([
      {
        kind: "session.attached",
        payload: {
          holder: "external",
          nativeId: live,
          reason: "attach",
          runtime: "claude-code",
          sessionId: result.session.id,
        },
      },
    ]);
    expect(await readFile(livePath)).toEqual(before);
    const after = await stat(livePath);
    expect(after.mtimeMs).toBe(hourAgo.getTime());
  });

  it("launches nothing on a session another driver holds", async () => {
    const [claim] = rows(
      "SELECT session_id AS sessionId FROM session_adoptions WHERE native_id = ?",
      live,
    );
    const sessionId = String(claim?.sessionId);
    const refusal = await Effect.runPromise(
      harness.database.findSessionClaimRefusal(sessionId),
    );
    expect(refusal?.code).toBe("session_read_only");
    const resumed = await resume(sessionId, "command_resume_read_only");
    expect(resumed.state).toBe("failed");
    expect(resumed.shown).toContain("read-only");
    expect(resumed.launches).toBe(0);
  });

  it("attaches an ended session with Maia as its writer and resolves the Workspace", async () => {
    const preview = await previewed(attachPreview(ended));
    expect(preview).toMatchObject({
      liveness: "ended",
      workspaceId,
      writer: "maia",
    });
    const result = await attached(ended);
    expect(result.adoption.writer).toBe("maia");
    expect(
      await Effect.runPromise(
        harness.database.findSessionClaimRefusal(result.session.id),
      ),
    ).toBeUndefined();
  });

  it("refuses a directory the runtime did not record and keeps it in a retry's identity", async () => {
    const wrong = await fail(
      attachPreview(elsewhere, { attach: true, cwd: harness.worktree }),
    );
    expect(wrong.code).toBe("adoption_refused");
    expect(wrong.message).toContain(harness.repository);
    const named = { attach: true, commandId: "command_attach_cwd" } as const;
    const first = await previewed(
      attachPreview(elsewhere, { ...named, cwd: harness.repository }),
    );
    expect(first.writer).toBe("maia");
    const other = await fail(attachPreview(elsewhere, named));
    expect(other.code).toBe("storage_conflict");
  });

  it("replays a read-only preview for an attach alone", async () => {
    await writeClaudePidRecord(harness.claudeRoot, 4343, elsewhere);
    const named = { commandId: "command_attach_replay" } as const;
    const first = await previewed(
      attachPreview(elsewhere, { ...named, attach: true }),
    );
    expect(first.writer).toBe("external");
    const replayed = await previewed(
      attachPreview(elsewhere, { ...named, attach: true }),
    );
    expect(replayed.inputDigest).toBe(first.inputDigest);
    const adopt = await fail(attachPreview(elsewhere, { ...named }));
    expect(adopt.code).toBe("storage_conflict");
  });

  it("refuses an attach that names no Workspace when no ready Workspace has the session's directory", async () => {
    const refusal = await fail(attachPreview(unplaced));
    expect(refusal.code).toBe("adoption_refused");
    expect(refusal.message).toContain(
      `no ready Workspace whose primary checkout is ${harness.worktree}`,
    );
  });

  it("refuses an attach that names no Workspace when two ready Workspaces have the session's directory", async () => {
    // The store keeps one checkout per path, so a store read that finds two stands in for them.
    const services = {
      ...harness.services,
      database: {
        ...harness.services.database,
        readAdoptionWorkspacesAt: () =>
          Effect.succeed([workspaceId, "workspace_second"]),
      },
    };
    const refusal = await Effect.runPromise(
      Effect.flip(executeDiscoveryRequest(services, attachPreview(doubled))),
    );
    expect(refusal.code).toBe("adoption_refused");
    expect(refusal.message).toContain(
      `more than one ready Workspace whose primary checkout is ${harness.repository}`,
    );
    const named = await Effect.runPromise(
      executeDiscoveryRequest(
        services,
        attachPreview(doubled, { attach: true, workspaceId }),
      ),
    );
    expect(named).toMatchObject({ workspaceId, writer: "maia" });
  });
});

/**
 * These steps share one claim, the ended session's that the attach steps
 * above create, and run in order: the preview, the refusals, the release,
 * then what a released claim allows.
 */
describe("session detach", () => {
  let sessionId = "";
  let preview: DetachPreview;

  it("previews the claim it would release and changes nothing", async () => {
    const [claim] = rows(
      "SELECT session_id AS sessionId FROM session_adoptions WHERE native_id = ?",
      ended,
    );
    sessionId = String(claim?.sessionId);
    preview = await detachPreview(sessionId, "command_detach_1");
    expect(preview.attachment).toEqual({
      executor: "claude-code",
      nativeId: ended,
      writer: "maia",
    });
    expect(claimOf(sessionId)).toHaveLength(1);
    const unknown = await fail({
      method: "session.detach.preview",
      parameters: { commandId: "command_detach_none", sessionId: "session_x" },
    });
    expect(unknown.code).toBe("resource_not_found");
  });

  it("refuses a confirmation this Node did not seal for this claim", async () => {
    const confirmation = detachConfirm(preview);
    if (confirmation.method !== "session.detach.confirm")
      throw new Error("method");
    const forged = await fail({
      ...confirmation,
      parameters: { ...confirmation.parameters, proof: "A".repeat(43) },
    });
    const other = await detachPreview(sessionId, "command_detach_other");
    const swapped = await fail({
      ...confirmation,
      parameters: {
        ...confirmation.parameters,
        inputDigest: other.inputDigest,
        proof: other.proof,
        validUntil: other.validUntil,
      },
    });
    expect([forged.code, swapped.code]).toEqual([
      "storage_conflict",
      "storage_conflict",
    ]);
    expect(claimOf(sessionId)).toHaveLength(1);
  });

  it("refuses while Maia runs the Session", async () => {
    setActivation(sessionId, "ready");
    const running = await fail(detachConfirm(preview));
    expect(running.code).toBe("storage_conflict");
    expect(running.message).toContain("maia session stop");
    setActivation(sessionId, "stopped");
  });

  it("releases the claim once, with a receipt on the Session, and leaves the native session alone", async () => {
    const released = await run(detachConfirm(preview));
    if (released.method !== "session.detach.confirm") throw new Error("method");
    expect(released).toMatchObject({
      attachment: preview.attachment,
      delivery: "new",
      receipt: {
        method: "session.detach.confirm",
        target: { id: sessionId, type: "session" },
      },
      sessionId,
    });
    expect(claimOf(sessionId)).toEqual([]);
    expect(attachmentEvents(sessionId).map(({ kind }) => kind)).toEqual([
      "session.attached",
      "session.detached",
    ]);
    expect(attachmentEvents(sessionId)[1]?.payload).toEqual({
      holder: "maia",
      nativeId: ended,
      reason: "detach",
      runtime: "claude-code",
      sessionId,
    });
    const replayed = await run(detachConfirm(preview));
    expect(replayed).toMatchObject({
      delivery: "duplicate",
      receipt: released.receipt,
    });
    const again = await fail({
      method: "session.detach.preview",
      parameters: { commandId: "command_detach_2", sessionId },
    });
    expect(again.code).toBe("session_detached");
  });

  it("never resumes a detached Session and lets the native session be attached again", async () => {
    const resumed = await resume(sessionId, "command_resume_detached");
    expect(resumed.state).toBe("failed");
    expect(resumed.shown).toContain("detached");
    expect(resumed.launches).toBe(0);
    const result = await attached(ended);
    expect(result.session.id).not.toBe(sessionId);
    expect(result.adoption.writer).toBe("maia");
  });

  it("serves the operator alone", async () => {
    const worker = await Effect.runPromise(
      Effect.flip(
        executeDiscoveryRequest(
          harness.services,
          {
            method: "session.detach.preview",
            parameters: { commandId: "command_detach_worker", sessionId },
          },
          new Uint8Array([1]),
        ),
      ),
    );
    expect(worker.code).toBe("authentication_failed");
  });
});

describe("a detach confirmation's expiry", () => {
  it("refuses a confirmation once its preview expired, and releases the claim on a fresh one", async () => {
    const { session } = await attached(expiring);
    const preview = (commandId: string) =>
      executeDiscoveryRequest(harness.services, {
        method: "session.detach.preview",
        parameters: { commandId, sessionId: session.id },
      }).pipe(
        Effect.filterOrElse(
          (result): result is DetachPreview =>
            result.method === "session.detach.preview",
          () => Effect.die("method"),
        ),
      );
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.now());
        const stale = yield* preview("command_detach_expiring");
        yield* TestClock.adjust(PREVIEW_TTL_MS + 1);
        const expired = yield* Effect.flip(
          executeDiscoveryRequest(harness.services, detachConfirm(stale)),
        );
        const claims = claimOf(session.id).length;
        const fresh = yield* preview("command_detach_fresh");
        yield* TestClock.adjust(PREVIEW_TTL_MS - 1);
        const released = yield* executeDiscoveryRequest(
          harness.services,
          detachConfirm(fresh),
        );
        return { claims, expired, released };
      }).pipe(Effect.provide(TestClock.layer())),
    );
    expect(outcome.expired.code).toBe("storage_conflict");
    expect(outcome.expired.message).toContain("has expired");
    expect(outcome.claims).toBe(1);
    expect(outcome.released).toMatchObject({
      delivery: "new",
      method: "session.detach.confirm",
      sessionId: session.id,
    });
    expect(claimOf(session.id)).toEqual([]);
  });
});
