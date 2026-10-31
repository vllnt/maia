import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { sessionLifecycleRequestDigest } from "../../session/storage/record/index.js";
import {
  type DiscoveryRequest,
  executeDiscoveryRequest,
  requireAdoptedSessionResumable,
} from "../index.js";
import {
  codexThread,
  writeClaudePidRecord,
  writeClaudeSession,
} from "../testing/fixtures.js";
import {
  ACTOR_ID,
  createSystemDefaultConnection,
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "../testing/harness.js";

const ended = "0e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const live = "1e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const inWorktree = "2e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const later = "3e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const retried = "4e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
let harness: DiscoveryHarness;
let workspaceId = "";
let projectId = "";
let sequence = 0;
let adoptedSessionId = "";

const run = (request: DiscoveryRequest) =>
  Effect.runPromise(executeDiscoveryRequest(harness.services, request));
const fail = (request: DiscoveryRequest): Promise<NodeRuntimeError> =>
  Effect.runPromise(
    Effect.flip(executeDiscoveryRequest(harness.services, request)),
  );

const preview = (
  executor: "claude-code" | "codex-cli",
  nativeId: string,
  attestEnded?: true,
): DiscoveryRequest => {
  sequence += 1;
  return {
    method: "session.adopt.preview",
    parameters: {
      ...(attestEnded === undefined ? {} : { attestEnded }),
      commandId: `command_adopt_${String(sequence)}`,
      executor,
      nativeId,
      workspaceId,
    },
  };
};

const previewId = async (request: DiscoveryRequest) => {
  const result = await run(request);
  if (result.method !== "session.adopt.preview") throw new Error("method");
  return result;
};

const commandPreview = (
  commandId: string,
  nativeId: string,
): DiscoveryRequest => ({
  method: "session.adopt.preview",
  parameters: { commandId, executor: "claude-code", nativeId, workspaceId },
});

const retriedPreview = (nativeId: string): DiscoveryRequest =>
  commandPreview("command_adopt_retried", nativeId);

/** A preview row as another retry or actor left it; its body never decodes. */
const storedPreview = (input: {
  readonly actorId: string;
  readonly commandId: string;
  readonly expiresAt: string;
}) =>
  harness.database.storeDiscoveryPreview({
    ...input,
    kind: "adopt",
    previewId: `adopt_${input.commandId.padEnd(43, "x").slice(0, 43)}`,
    previewJson: "{}",
  });

const confirm = (id: string): DiscoveryRequest => ({
  method: "session.adopt.confirm",
  parameters: { previewId: id },
});

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
  vi.stubEnv("CLAUDE_CONFIG_DIR", harness.claudeRoot);
  const sessions = [
    { cwd: harness.repository, sessionId: ended },
    { cwd: harness.repository, sessionId: live },
    { cwd: harness.worktree, sessionId: inWorktree },
    { cwd: harness.repository, sessionId: later },
    { cwd: harness.repository, sessionId: retried },
  ];
  await Promise.all(
    sessions.map((session) =>
      writeClaudeSession(harness.claudeRoot, {
        ...session,
        modifiedAt: hourAgo,
        prompt: "Prompt",
      }),
    ),
  );
  await writeClaudePidRecord(harness.claudeRoot, 4242, live);
  await harness.writeCodex([
    codexThread({
      cwd: harness.worktree,
      id: "codex_feature",
      updatedAt: Math.floor(hourAgo.getTime() / 1000),
    }),
  ]);
  const registered = await Effect.runPromise(
    harness.register({
      commandId: "command_register_app",
      expectedRevision: "0",
      name: "App",
      rootPath: harness.repository,
    }),
  );
  workspaceId = registered.workspace.id;
  projectId = registered.project.id;
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await harness.release();
});

describe("session adoption", () => {
  it("names the missing system-default Connection and how to create it", async () => {
    const refused = await fail(preview("claude-code", ended));
    expect(refused.code).toBe("adoption_refused");
    expect(refused.message).toContain(
      "maia connection create --name claude --executor claude-code --root system-default",
    );
  });

  it("adopts an ended Claude session once, stopped on its native identity", async () => {
    const connectionId = await createSystemDefaultConnection(
      harness.database,
      "claude-code",
      projectId,
    );
    const previewed = await previewId(preview("claude-code", ended));
    expect(previewed).toMatchObject({
      connectionId,
      liveness: "ended",
      workingDirectory: harness.repository,
      workingDirectoryOrigin: "original",
    });
    const adopted = await run(confirm(previewed.previewId));
    if (adopted.method !== "session.adopt.confirm") throw new Error("method");
    adoptedSessionId = adopted.session.id;
    expect(adopted.session).toMatchObject({
      executor: { connectionId, kind: "claude-code" },
      state: "stopped",
    });
    const replayed = await run(confirm(previewed.previewId));
    expect(replayed).toMatchObject({
      delivery: "duplicate",
      receipt: adopted.receipt,
    });
    const database = new DatabaseSync(
      join(harness.root, "node", "maia.sqlite"),
    );
    const activation = database
      .prepare(
        `SELECT status, runtime_thread_id AS thread, working_directory AS cwd
         FROM session_runtime_activations WHERE session_id = ?`,
      )
      .get(adopted.session.id);
    database.close();
    expect(activation).toEqual({
      cwd: harness.repository,
      status: "stopped",
      thread: ended,
    });
    const again = await fail(preview("claude-code", ended));
    expect(again.message).toContain(adopted.session.id);
    const resumeParameters = {
      commandId: "command_resume_adopted",
      expectedRevision: adopted.session.revision,
      sessionId: adopted.session.id,
    };
    const resumed = await Effect.runPromise(
      harness.database.resumeSession({
        actorId: "actor_local_user",
        parameters: resumeParameters,
        requestDigest: sessionLifecycleRequestDigest(
          "session.resume",
          resumeParameters,
        ),
      }),
    );
    expect(resumed.session.state).toBe("recovering");
  });

  it("rechecks native liveness before every resume of an adopted Session", async () => {
    const resumable = (sessionId: string) =>
      Effect.runPromise(
        Effect.result(
          requireAdoptedSessionResumable(harness.services, sessionId),
        ),
      );
    const other = await resumable("session_not_adopted");
    const quiet = await resumable(adoptedSessionId);
    expect([other._tag, quiet._tag]).toEqual(["Success", "Success"]);
    await writeClaudePidRecord(harness.claudeRoot, 5151, ended);
    const live = await resumable(adoptedSessionId);
    expect(live._tag === "Failure" && live.failure.code).toBe(
      "adoption_refused",
    );
    await rm(join(harness.claudeRoot, "sessions", "5151.json"));
    await writeFile(join(harness.claudeRoot, "sessions", "5152.json"), "{");
    const unreadable = await resumable(adoptedSessionId);
    expect(
      unreadable._tag === "Failure" && unreadable.failure.message,
    ).toContain("session records");
    await rm(join(harness.claudeRoot, "sessions", "5152.json"));
  });

  it("refuses a live session and a Claude session outside the checkout", async () => {
    const running = await fail(preview("claude-code", live));
    expect(running.message).toContain("pid-record");
    const moved = await fail(preview("claude-code", inWorktree));
    expect(moved.message).toContain("own directory");
  });

  it("relocates a Codex thread only after a person attests it ended", async () => {
    await createSystemDefaultConnection(
      harness.database,
      "codex-cli",
      projectId,
    );
    const unknown = await fail(preview("codex-cli", "codex_feature"));
    expect(unknown.message).toContain("--attest-ended");
    const previewed = await previewId(
      preview("codex-cli", "codex_feature", true),
    );
    expect(previewed).toMatchObject({
      attestEnded: true,
      liveness: "unknown",
      workingDirectory: harness.repository,
      workingDirectoryOrigin: "relocated",
    });
    const adopted = await run(confirm(previewed.previewId));
    expect(adopted).toMatchObject({
      adoption: { executor: "codex-cli", workingDirectoryOrigin: "relocated" },
      delivery: "new",
    });
  });

  it("fails closed when liveness evidence cannot be read", async () => {
    const unreadable = join(harness.claudeRoot, "sessions", "999.json");
    await writeFile(unreadable, "{");
    const noEvidence = await fail(preview("claude-code", later));
    expect(noEvidence.message).toContain("attestEnded");
    await rm(unreadable);
  });

  it("replays a retried preview command and refuses one with other input", async () => {
    const first = await previewId(retriedPreview(retried));
    const replayed = await previewId(retriedPreview(retried));
    expect(replayed.previewId).not.toBe(first.previewId);
    expect(replayed).toEqual({ ...first, previewId: replayed.previewId });
    const other = await fail(retriedPreview(later));
    expect(other).toMatchObject({
      code: "storage_conflict",
      message: "The command identifier was already used for different input.",
    });
    const superseded = await fail(confirm(first.previewId));
    expect(superseded).toMatchObject({
      code: "storage_conflict",
      message: "No preview has this ID for you; preview again.",
    });
    const adopted = await run(confirm(replayed.previewId));
    expect(adopted).toMatchObject({ delivery: "new" });
    const afterConfirm = await fail(retriedPreview(retried));
    expect(afterConfirm).toMatchObject({
      code: "storage_conflict",
      message: expect.stringContaining("already confirmed"),
    });
  });

  it("previews anew once a retried command's preview expired", async () => {
    await Effect.runPromise(
      storedPreview({
        actorId: ACTOR_ID,
        commandId: "command_adopt_expired",
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
      }),
    );
    const fresh = await previewId(
      commandPreview("command_adopt_expired", later),
    );
    expect(fresh).toMatchObject({
      commandId: "command_adopt_expired",
      liveness: "ended",
      nativeId: later,
    });
    const replayed = await previewId(
      commandPreview("command_adopt_expired", later),
    );
    expect(replayed).toEqual({ ...fresh, previewId: replayed.previewId });
  });

  it("refuses a preview command another actor used", async () => {
    await Effect.runPromise(
      storedPreview({
        actorId: "actor_other",
        commandId: "command_adopt_foreign",
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
    );
    const foreign = await fail(commandPreview("command_adopt_foreign", later));
    expect(foreign).toMatchObject({
      code: "storage_conflict",
      message: "The command identifier was already used for different input.",
    });
  });

  it("refuses a confirmation after its account changed", async () => {
    const previewed = await previewId(preview("claude-code", later));
    await Effect.runPromise(
      harness.database.executeConnectionRequest("actor_local_user", {
        method: "connection.state.set",
        parameters: {
          commandId: "command_disable_claude",
          connectionId: previewed.connectionId,
          expectedRevision: "1",
          state: "disabled",
        },
      }),
    );
    const changed = await fail(confirm(previewed.previewId));
    expect(changed.code).toBe("storage_conflict");
  });

  it("refuses an unknown preview and one of another kind", async () => {
    const unknown = await fail(confirm(`adopt_${"x".repeat(43)}`));
    expect(unknown.code).toBe("storage_conflict");
  });
});
