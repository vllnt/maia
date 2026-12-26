import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect, Ref } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ExecutorRegistry } from "../../harness/conversation/index.js";
import { RepositoryInspector } from "../../project-workspace/repository/index.js";
import type { HostAuthoritySetting } from "../../session/host-authority/index.js";
import {
  executeSessionRequest,
  reconcileSessionActivations,
} from "../../session/index.js";
import { sessionLifecycleRequestDigest } from "../../session/storage/record/index.js";
import {
  steerUnsupported,
  vendorExecutorRegistry,
} from "../../testing/fake-runtimes/index.js";
import {
  adoptionGuardOf,
  type DiscoveryRequest,
  executeDiscoveryRequest,
  requireAdoptedSessionResumable,
} from "../index.js";
import {
  writeClaudePidRecord,
  writeClaudeSession,
} from "../testing/fixtures.js";
import {
  createSystemDefaultConnection,
  type DiscoveryHarness,
  makeDiscoveryHarness,
} from "../testing/harness.js";

import type { HostAdoption } from "./host.js";

const first = "5e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const second = "6e1c9f7a-1b2c-4d5e-8f90-1234567890ab";
const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
let harness: DiscoveryHarness;
let workspaceId = "";
let sequence = 0;
let adoptedId = "";
let adoptedRevision = "";

const servicesFor = (
  setting: HostAuthoritySetting | undefined,
  hostClaudeConfigRoot = harness.claudeRoot,
) => ({
  ...harness.services,
  hostClaudeConfigRoot,
  ...(setting === undefined ? {} : { hostAuthority: setting }),
});

const runWith = (setting: HostAuthoritySetting | undefined) => {
  const services = servicesFor(setting);
  return (request: DiscoveryRequest) =>
    Effect.runPromise(executeDiscoveryRequest(services, request));
};
const failWith = (
  setting?: HostAuthoritySetting,
  hostClaudeConfigRoot?: string,
) => {
  const services = servicesFor(setting, hostClaudeConfigRoot);
  return (request: DiscoveryRequest) =>
    Effect.runPromise(Effect.flip(executeDiscoveryRequest(services, request)));
};

const inspector = RepositoryInspector.of({
  inspect: () => Effect.die("A refusal never inspects a repository."),
  revalidate: () => Effect.void,
});

const runtime = () => ({
  maiaVersion: "0.0.0-test",
  runtimeDirectory: harness.root,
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

const resume = (hostClaudeConfigRoot: string) =>
  Effect.runPromise(
    Effect.result(
      requireAdoptedSessionResumable(
        servicesFor("enabled", hostClaudeConfigRoot),
        adoptedId,
      ),
    ),
  );

const hostPreview = (
  nativeId: string,
  extra: HostAdoption & {
    readonly executor?: "claude-code" | "codex-cli";
  } = {},
): DiscoveryRequest => {
  sequence += 1;
  return {
    method: "session.adopt.preview",
    parameters: {
      commandId: `command_host_adopt_${String(sequence)}`,
      executor: "claude-code",
      hostAuthority: true,
      nativeId,
      workspaceId,
      ...extra,
    },
  };
};

beforeAll(async () => {
  harness = await makeDiscoveryHarness();
  vi.stubEnv("CLAUDE_CONFIG_DIR", harness.claudeRoot);
  await Promise.all(
    [first, second].map((sessionId) =>
      writeClaudeSession(harness.claudeRoot, {
        cwd: harness.repository,
        modifiedAt: hourAgo,
        prompt: "Prompt",
        sessionId,
      }),
    ),
  );
  const registered = await Effect.runPromise(
    harness.register({
      commandId: "command_register_host_app",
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

describe("host-authority adoption", () => {
  it("refuses at preview while the Node has not enabled the mode", async () => {
    const refused = await failWith()(hostPreview(first));
    expect(refused.code).toBe("host_authority_disabled");
    const off = await failWith("disabled")(hostPreview(first));
    expect(off.code).toBe("host_authority_disabled");
  });

  it("refuses host authority for a Codex session before it looks anything up", async () => {
    const refused = await failWith("enabled")(
      hostPreview(first, { executor: "codex-cli" }),
    );
    expect(refused.code).toBe("adoption_refused");
    expect(refused.message).toContain("Claude Code sessions only");
  });

  it("refuses a permission mode Claude Code does not define", async () => {
    const refused = await failWith("enabled")(
      hostPreview(first, { permission: "untrusted" }),
    );
    expect(refused.message).toContain(
      "not one the claude-code executor defines",
    );
  });

  it("refuses a session store the host launch would not read", async () => {
    const refused = await failWith(
      "enabled",
      join(harness.root, "other-claude-folder"),
    )(hostPreview(first));
    expect(refused.code).toBe("adoption_refused");
    expect(refused.message).toContain("CLAUDE_CONFIG_DIR");
  });

  it("binds the mode into the preview and refuses a confirmation after the switch is turned off", async () => {
    const previewed = await runWith("enabled")(
      hostPreview(first, { permission: "acceptEdits" }),
    );
    if (!("previewId" in previewed)) throw new Error("method");
    expect(previewed).toMatchObject({
      hostAuthority: true,
      permission: "acceptEdits",
    });
    const refused = await failWith("disabled")({
      method: "session.adopt.confirm",
      parameters: { previewId: previewed.previewId },
    });
    expect(refused.code).toBe("host_authority_disabled");
  });

  it("adopts into a host-authority Session whose containment is none", async () => {
    const run = runWith("enabled");
    const previewed = await run(hostPreview(second, { permission: "plan" }));
    if (!("previewId" in previewed)) throw new Error("method");
    const adopted = await run({
      method: "session.adopt.confirm",
      parameters: { previewId: previewed.previewId },
    });
    if (adopted.method !== "session.adopt.confirm") throw new Error("method");
    adoptedId = adopted.session.id;
    adoptedRevision = adopted.session.revision;
    expect(adopted.session).toMatchObject({
      containment: "none",
      state: "stopped",
    });
    const database = new DatabaseSync(
      join(harness.root, "node", "maia.sqlite"),
    );
    const event = database
      .prepare(
        `SELECT payload_json AS payload FROM domain_events
         WHERE aggregate_id = ? AND event_type = 'session.created'`,
      )
      .get(adopted.session.id);
    database.close();
    expect(JSON.parse(String(event?.payload))).toMatchObject({
      authorizedBy: "actor_local_user",
      containment: "none",
      cwd: harness.repository,
      permission: "plan",
    });
    const replayed = await run({
      method: "session.adopt.confirm",
      parameters: { previewId: previewed.previewId },
    });
    expect(replayed).toMatchObject({
      delivery: "duplicate",
      receipt: adopted.receipt,
    });
  });

  it("refuses a resume after the Node restarts on another Claude folder", async () => {
    const same = await resume(harness.claudeRoot);
    const moved = await resume(join(harness.root, "other-claude-folder"));
    expect(same._tag).toBe("Success");
    expect(moved._tag === "Failure" && moved.failure.code).toBe(
      "adoption_refused",
    );
    expect(moved._tag === "Failure" && moved.failure.message).toContain(
      "CLAUDE_CONFIG_DIR",
    );
  });

  it("fails startup recovery of a host adoption on another Claude folder without launching", async () => {
    const parameters = {
      commandId: "command_resume_host_adopted",
      expectedRevision: adoptedRevision,
      sessionId: adoptedId,
    };
    await Effect.runPromise(
      harness.database.resumeSession({
        actorId: "actor_local_user",
        parameters,
        requestDigest: sessionLifecycleRequestDigest(
          "session.resume",
          parameters,
        ),
      }),
    );
    const launches = await Effect.runPromise(Ref.make(0));
    const executors = countingExecutors(launches);
    const moved = servicesFor(
      "enabled",
      join(harness.root, "other-claude-folder"),
    );
    await Effect.runPromise(
      reconcileSessionActivations({
        adoptionGuard: (sessionId) =>
          requireAdoptedSessionResumable(moved, sessionId),
        database: harness.database,
        executors,
        hostAuthority: "enabled",
        inspector,
        runtime: runtime(),
      }),
    );
    const shown = await Effect.runPromise(
      harness.database.showSession(adoptedId),
    );
    expect(shown.session.state).toBe("failed");
    expect(JSON.stringify(shown)).toContain("CLAUDE_CONFIG_DIR");
    expect(await Effect.runPromise(Ref.get(launches))).toBe(0);
  });

  it("refuses an explicit resume whose native session goes live after the early check", async () => {
    const before = await Effect.runPromise(
      harness.database.showSession(adoptedId),
    );
    const services = servicesFor("enabled");
    const early = await Effect.runPromise(
      Effect.result(requireAdoptedSessionResumable(services, adoptedId)),
    );
    expect(early._tag).toBe("Success");
    const launches = await Effect.runPromise(Ref.make(0));
    const goesLive = Effect.promise(() =>
      writeClaudePidRecord(harness.claudeRoot, 5353, second),
    );
    await Effect.runPromise(
      executeSessionRequest(
        {
          ...adoptionGuardOf(services, harness.database),
          database: harness.database,
          executors: countingExecutors(launches),
          headroom: goesLive,
          hostAuthority: "enabled",
          inspector,
          runtime: runtime(),
        },
        {
          method: "session.resume",
          parameters: {
            commandId: "command_resume_host_race",
            expectedRevision: before.session.revision,
            sessionId: adoptedId,
          },
        },
      ),
    );
    await rm(join(harness.claudeRoot, "sessions", "5353.json"));
    const shown = await Effect.runPromise(
      harness.database.showSession(adoptedId),
    );
    expect(shown.session.state).toBe("failed");
    expect(JSON.stringify(shown)).toContain("Another client runs");
    expect(await Effect.runPromise(Ref.get(launches))).toBe(0);
  });

  it("fails a host Session closed when the Node wires no adoption check", async () => {
    const before = await Effect.runPromise(
      harness.database.showSession(adoptedId),
    );
    const launches = await Effect.runPromise(Ref.make(0));
    await Effect.runPromise(
      executeSessionRequest(
        {
          database: harness.database,
          executors: countingExecutors(launches),
          hostAuthority: "enabled",
          inspector,
          runtime: runtime(),
        },
        {
          method: "session.resume",
          parameters: {
            commandId: "command_resume_host_unguarded",
            expectedRevision: before.session.revision,
            sessionId: adoptedId,
          },
        },
      ),
    );
    const shown = await Effect.runPromise(
      harness.database.showSession(adoptedId),
    );
    expect(shown.session.state).toBe("failed");
    expect(await Effect.runPromise(Ref.get(launches))).toBe(0);
  });

  it("refuses a retried preview command once the switch is turned off", async () => {
    const request = hostPreview(first, { permission: "plan" });
    const stored = await runWith("enabled")(request);
    expect(stored.method).toBe("session.adopt.preview");
    const retried = await failWith("disabled")(request);
    expect(retried.code).toBe("host_authority_disabled");
  });

  it("skips a host-adopted session when the switch is off, as it did when the switch was on", async () => {
    const request = hostPreview(second, { permission: "plan" });
    const skipped = await runWith("disabled")(request);
    expect(skipped).toMatchObject({
      alreadyAdopted: { sessionId: adoptedId },
      nativeId: second,
    });
  });
});
