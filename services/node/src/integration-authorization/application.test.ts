import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  integrationApplyClaudeCodeResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationRemoveClaudeCodeResultSchema,
  integrationStatusAntigravityResultSchema,
  integrationStatusClaudeCodeResultSchema,
} from "@maiaos/protocol";
import { Effect, Option, Ref } from "effect";
import { expect } from "vitest";

import { ANTIGRAVITY_ACP_ENTRY } from "../executors/antigravity/index.js";
import type { ResolvedProfilePaths } from "../runtime/index.js";
import {
  processResourceManagerRevokeIntegrationAuthorization,
  type ProcessResourceManagerWithIntegrationRevocation,
} from "../runtime/process/resource/contract/index.js";
import { unavailableProcessResourceManagerHealth } from "../runtime/process/resource/index.js";
import { nodeDatabaseInternals } from "../storage/database/index.js";

import {
  acpIntegrationApplication,
  applyVendorIntegration,
  claudeCodeIntegrationApplication,
  codexIntegrationApplication,
  type IntegrationAuthorizationApplication,
  planVendorIntegration,
  removeVendorIntegration,
  showVendorIntegration,
} from "./application.js";
import { acpVouchPolicyRevision } from "./executables/index.js";
import { executeIntegrationAuthorizationRequest } from "./requests.js";

const claudeBytes = Buffer.concat([
  Buffer.from("cffaedfe", "hex"),
  Buffer.from("fake claude 2.0.0"),
]);
const claudeSha256 = createHash("sha256").update(claudeBytes).digest("hex");

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const pathsIn = (root: string): ResolvedProfilePaths => ({
  connectionDescriptorPath: join(root, "connection.json"),
  credentialPath: join(root, "auth.token"),
  databasePath: join(root, "maia.sqlite"),
  endpointAddress: join(root, "node.sock"),
  lockPath: join(root, "instance.lock"),
  observabilityPath: join(root, "events.ndjson"),
  profile: "test",
  runtimeDirectory: root,
  stateDirectory: root,
  transport: "unix",
});

type Revocation = {
  readonly authorizationRevision: string;
  readonly integration: string;
};

const makeManager = (revocations: Ref.Ref<readonly Revocation[]>) => {
  const manager: ProcessResourceManagerWithIntegrationRevocation = {
    activeCount: Effect.succeed(0),
    health: Effect.succeed(unavailableProcessResourceManagerHealth),
    [processResourceManagerRevokeIntegrationAuthorization]: (input) =>
      Ref.update(revocations, (current) => [...current, input]).pipe(
        Effect.as({ matchedTrees: 0, state: "clean" as const }),
      ),
    refresh: Effect.void,
    spawn: () => Effect.die("The Claude Code application never spawns."),
  };
  return manager;
};

const installClaude = (root: string) =>
  Effect.promise(async () => {
    const bin = join(root, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "claude"), claudeBytes, { mode: 0o755 });
    return bin;
  });

const openApplication = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "maia-claude-application-"))),
    (directory) =>
      Effect.promise(() => rm(directory, { force: true, recursive: true })),
  );
  const database = yield* Effect.acquireRelease(
    nodeDatabaseInternals.acquireAtVersion(
      pathsIn(root),
      nodeDatabaseInternals.latestSchemaVersion,
    ),
    (resource) => Effect.orDie(resource.release),
  );
  const revocations = yield* Ref.make<readonly Revocation[]>([]);
  const application: IntegrationAuthorizationApplication = {
    claudeCode: { pathValue: yield* installClaude(root), stateDirectory: root },
    database,
    installedHarnesses: { scan: () => Effect.succeed([]) },
    manager: makeManager(revocations),
  };
  return { application, revocations, root };
});

const planClaude = (application: IntegrationAuthorizationApplication) =>
  planVendorIntegration(application, claudeCodeIntegrationApplication, {
    commandId: "command_plan_claude",
    requestDigest: digest("digest_plan_claude"),
  });

it.effect("plans Claude Code against its private snapshot", () =>
  Effect.gen(function* () {
    const { application, root } = yield* openApplication;
    const plan = yield* planClaude(application);
    const snapshot = join(
      root,
      "integrations",
      "claude-code",
      claudeSha256,
      "claude",
    );
    const metadata = yield* Effect.promise(() => lstat(snapshot));

    expect(plan.planId).toMatch(/^plan_claude_code_[0-9a-f]{48}$/u);
    expect(plan.integration).toBe("claude-code");
    expect(plan.target).toMatchObject({
      adapter: "claude-code",
      adapterVersion: "claude-agent-sdk-v1",
      executableIdentity: {
        inode: metadata.ino.toString(),
        sizeBytes: String(claudeBytes.byteLength),
      },
      executablePath: snapshot,
      executableSha256: claudeSha256,
      ownerKinds: ["claude-code-login", "claude-code-session"],
      sandboxPolicyRevision: "adr-009-claude-read-v1",
      vouchPolicyRevision: "adr-009-claude-vouch-v1",
    });
    expect(
      yield* application.database.readCodexIntegrationPlan(plan.planId),
    ).toBeUndefined();
  }).pipe(Effect.scoped),
);

it.effect("applies, shows, and removes the Claude Code authorization", () =>
  Effect.gen(function* () {
    const { application, revocations } = yield* openApplication;
    const plan = yield* planClaude(application);
    const crossVendor = yield* Effect.flip(
      applyVendorIntegration(application, codexIntegrationApplication, {
        commandId: "command_apply_as_codex",
        planId: plan.planId,
        requestDigest: digest("digest_apply_as_codex"),
      }),
    );
    const applied = yield* applyVendorIntegration(
      application,
      claudeCodeIntegrationApplication,
      {
        commandId: "command_apply_claude",
        planId: plan.planId,
        requestDigest: digest("digest_apply_claude"),
      },
    );
    const shown = yield* showVendorIntegration(
      application,
      claudeCodeIntegrationApplication,
    );
    const codexShown =
      yield* application.database.showCodexIntegrationAuthorization();
    const removed = yield* removeVendorIntegration(
      application,
      claudeCodeIntegrationApplication,
      {
        commandId: "command_remove_claude",
        requestDigest: digest("digest_remove"),
      },
    );
    const claudeShown =
      yield* application.database.showClaudeCodeIntegrationAuthorization();

    expect(crossVendor.code).toBe("resource_not_found");
    expect(applied.authorization).toMatchObject({
      executablePath: plan.target.executablePath,
      ownerKinds: ["claude-code-login", "claude-code-session"],
      state: "active",
    });
    expect(applied.receipt.target).toEqual({
      id: "claude-code",
      type: "integration-authorization",
    });
    expect(shown?.authorization.state).toBe("active");
    expect(codexShown).toBeUndefined();
    expect(removed.authorization.state).toBe("revoked");
    expect(claudeShown?.authorization.state).toBe("revoked");
    expect(yield* Ref.get(revocations)).toEqual([
      {
        authorizationRevision: applied.authorization.revision,
        integration: "claude-code",
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "lets a person retire a cleanup_unknown authorization and approve again",
  () =>
    Effect.gen(function* () {
      const { application, root } = yield* openApplication;
      const first = yield* planClaude(application);
      const applied = yield* applyVendorIntegration(
        application,
        claudeCodeIntegrationApplication,
        {
          commandId: "command_apply_fenced",
          planId: first.planId,
          requestDigest: digest("digest_apply_fenced"),
        },
      );
      yield* Effect.sync(() => {
        const raw = new DatabaseSync(join(root, "maia.sqlite"));
        raw
          .prepare(
            `UPDATE integration_authorization_revisions
             SET state = 'cleanup_unknown', revocation_started_at = ?,
                 cleanup_unknown_at = ?, updated_at = ?
             WHERE authorization_revision = ?`,
          )
          .run(
            applied.recordedAt,
            applied.recordedAt,
            applied.recordedAt,
            Number(applied.authorization.revision),
          );
        raw.close();
      });
      const second = yield* planVendorIntegration(
        application,
        claudeCodeIntegrationApplication,
        {
          commandId: "command_plan_after_fence",
          requestDigest: digest("digest_plan_after_fence"),
        },
      );
      const refused = yield* Effect.flip(
        applyVendorIntegration(application, claudeCodeIntegrationApplication, {
          commandId: "command_apply_while_fenced",
          planId: second.planId,
          requestDigest: digest("digest_apply_while_fenced"),
        }),
      );
      const removed = yield* removeVendorIntegration(
        application,
        claudeCodeIntegrationApplication,
        {
          commandId: "command_remove_fenced",
          requestDigest: digest("digest_remove_fenced"),
        },
      );
      const reapplied = yield* applyVendorIntegration(
        application,
        claudeCodeIntegrationApplication,
        {
          commandId: "command_apply_after_remove",
          planId: second.planId,
          requestDigest: digest("digest_apply_after_remove"),
        },
      );

      expect(refused.message).toContain(
        "run 'maia integration remove claude-code'. If it settles cleanup_unknown again, restart the Node and run it once more; then plan and apply.",
      );
      expect(removed.authorization.state).toBe("revoked");
      expect(reapplied.authorization.state).toBe("active");
    }).pipe(Effect.scoped),
);

it.effect("fails closed without a node PATH source for Claude Code", () =>
  Effect.gen(function* () {
    const { application } = yield* openApplication;
    const { claudeCode: _source, ...withoutSource } = application;
    const failure = yield* Effect.flip(planClaude(withoutSource));

    expect(failure.code).toBe("resource_not_found");
  }).pipe(Effect.scoped),
);

it.effect.skipIf(process.platform !== "darwin")(
  "serves the four Claude Code requests with protocol-valid results",
  () =>
    Effect.gen(function* () {
      const { application } = yield* openApplication;
      const execute = (
        request: Parameters<typeof executeIntegrationAuthorizationRequest>[1],
      ) =>
        executeIntegrationAuthorizationRequest(
          application,
          request,
          "command_envelope_claude",
        );
      const plan = integrationPlanClaudeCodeResultSchema.parse(
        yield* execute({
          method: "integration.plan.claude-code",
          parameters: { integration: "claude-code" },
        }),
      );
      const applied = integrationApplyClaudeCodeResultSchema.parse(
        yield* execute({
          method: "integration.apply.claude-code",
          parameters: {
            commandId: "command_apply_request",
            planId: plan.plan.planId,
          },
        }),
      );
      const status = integrationStatusClaudeCodeResultSchema.parse(
        yield* execute({
          method: "integration.status.claude-code",
          parameters: { integration: "claude-code" },
        }),
      );
      const removed = integrationRemoveClaudeCodeResultSchema.parse(
        yield* execute({
          method: "integration.remove.claude-code",
          parameters: {
            commandId: "command_remove_request",
            integration: "claude-code",
          },
        }),
      );

      expect(plan.plan.target.ownerKinds).toEqual([
        "claude-code-login",
        "claude-code-session",
      ]);
      expect(applied.authorization.state).toBe("active");
      expect(status.items[0]).toMatchObject({ nextAction: "none" });
      expect(removed.outcome).toBe("revoked");
    }).pipe(Effect.scoped),
);

const nativeAgyBytes = (): Buffer => {
  const buf = Buffer.alloc(64);
  buf.write("\u007FELF", 0, "latin1");
  buf[4] = 2;
  buf[5] = 1;
  buf[6] = 1;
  buf.writeUInt16LE(3, 16);
  buf.writeUInt16LE(62, 18);
  return buf;
};

it.effect(
  "binds Antigravity approval to native binary, pinned argv, refuses shims, and clears sign-in cache on status read (B3, S5)",
  () =>
    Effect.gen(function* () {
      const { application, root } = yield* openApplication;
      const realRoot = yield* Effect.promise(() => realpath(root));
      const agyBin = join(realRoot, "agy-bin");
      const shimBin = join(realRoot, "shim-bin");
      const agyPath = join(agyBin, "agy");
      const bytes = nativeAgyBytes();
      const expectedSha = createHash("sha256").update(bytes).digest("hex");
      yield* Effect.promise(async () => {
        await mkdir(agyBin);
        await mkdir(shimBin);
        await writeFile(agyPath, bytes, { mode: 0o755 });
        await writeFile(join(shimBin, "agy"), "#!/bin/sh\nexec true\n", {
          mode: 0o755,
        });
      });

      const statusReads = yield* Ref.make<readonly string[]>([]);
      const agyApp = acpIntegrationApplication(ANTIGRAVITY_ACP_ENTRY);
      const withAgy = (
        searchPath: string,
      ): IntegrationAuthorizationApplication => ({
        ...application,
        acpProvenance: { arch: "x64", platform: "linux" },
        onIntegrationStatusRead: (integration) =>
          Ref.update(statusReads, (list) => [...list, integration]),
        searchPath,
      });

      const shimRefused = yield* Effect.flip(
        planVendorIntegration(withAgy(shimBin), agyApp, {
          commandId: "command_plan_shim",
          requestDigest: digest("digest_plan_shim"),
        }),
      );
      expect(shimRefused.code).toBe("configuration_invalid");

      const plan = yield* planVendorIntegration(withAgy(agyBin), agyApp, {
        commandId: "command_plan_agy",
        requestDigest: digest("digest_plan_agy"),
      });
      expect(plan.target).toMatchObject({
        executablePath: agyPath,
        executableSha256: expectedSha,
        ownerKinds: ["antigravity-session"],
        vouchPolicyRevision: acpVouchPolicyRevision(ANTIGRAVITY_ACP_ENTRY),
      });

      const applied = yield* applyVendorIntegration(withAgy(agyBin), agyApp, {
        commandId: "command_apply_agy",
        planId: plan.planId,
        requestDigest: digest("digest_apply_agy"),
      });
      expect(applied.authorization.state).toBe("active");

      const status = integrationStatusAntigravityResultSchema.parse(
        yield* executeIntegrationAuthorizationRequest(
          withAgy(agyBin),
          {
            method: "integration.status.antigravity",
            parameters: { integration: "antigravity" },
          },
          "command_status_agy",
        ),
      );
      expect(status.items[0]).toMatchObject({ nextAction: "none" });
      expect(yield* Ref.get(statusReads)).toEqual(["antigravity"]);

      // Replacing the binary after planning refuses apply.
      const secondPlan = yield* planVendorIntegration(withAgy(agyBin), agyApp, {
        commandId: "command_plan_agy_2",
        requestDigest: digest("digest_plan_agy_2"),
      });
      yield* Effect.promise(() =>
        writeFile(agyPath, Buffer.concat([bytes, Buffer.from("replaced")]), {
          mode: 0o755,
        }),
      );
      const replaced = yield* Effect.flip(
        applyVendorIntegration(withAgy(agyBin), agyApp, {
          commandId: "command_apply_replaced",
          planId: secondPlan.planId,
          requestDigest: digest("digest_apply_replaced"),
        }),
      );
      expect(replaced.code).toBe("transport_failed");
    }).pipe(Effect.scoped),
);

/** A Codex the resolver found, whose `--version` reads as `version`. */
const withCodex = Effect.fn(function* (
  application: IntegrationAuthorizationApplication,
  root: string,
  version: Option.Option<string>,
) {
  const directory = join(
    yield* Effect.promise(() => realpath(root)),
    "codex-bin",
  );
  const path = join(directory, "codex");
  yield* Effect.promise(async () => {
    await mkdir(directory);
    await writeFile(path, nativeAgyBytes(), { mode: 0o755 });
  });
  const stat = yield* Effect.promise(() => lstat(path, { bigint: true }));
  const executable = {
    device: stat.dev.toString(),
    executableName: "codex",
    inode: stat.ino.toString(),
    path,
    sizeBytes: stat.size.toString(),
  };
  return {
    ...application,
    codexVersion: () => Effect.succeed(version),
    installedHarnesses: {
      ...application.installedHarnesses,
      resolveCodexForAuthorization: () =>
        Effect.succeed({ executable, state: "resolved" as const }),
    },
  } satisfies IntegrationAuthorizationApplication;
});

const planCodex = (application: IntegrationAuthorizationApplication) =>
  planVendorIntegration(application, codexIntegrationApplication, {
    commandId: "command_plan_codex",
    requestDigest: digest("digest_plan_codex"),
  });

it.effect.each([
  {
    message: /older than 0\.153\.0/u,
    reports: "an old version",
    version: Option.some("0.0.1"),
  },
  {
    message: /reported no version Maia can read/u,
    reports: "no version",
    version: Option.none<string>(),
  },
])("refuses to plan a Codex that reports $reports", ({ message, version }) =>
  Effect.gen(function* () {
    const { application, root } = yield* openApplication;
    const refused = yield* Effect.flip(
      planCodex(yield* withCodex(application, root, version)),
    );
    expect(refused.code).toBe("configuration_invalid");
    expect(refused.message).toMatch(message);
  }),
);

it.effect("refuses to plan Codex on a Node that cannot read its version", () =>
  Effect.gen(function* () {
    const { application, root } = yield* openApplication;
    const { codexVersion: _unread, ...withoutReader } = yield* withCodex(
      application,
      root,
      Option.some("0.153.0"),
    );
    const refused = yield* Effect.flip(planCodex(withoutReader));
    expect(refused.code).toBe("resource_not_found");
  }),
);

it.effect("plans a Codex at the oldest supported version", () =>
  Effect.gen(function* () {
    const { application, root } = yield* openApplication;
    const plan = yield* planCodex(
      yield* withCodex(application, root, Option.some("0.153.0")),
    );
    expect(plan.target.executableIdentity.sizeBytes).toBe("64");
  }),
);

it.effect(
  "refuses to plan a Codex whose bytes change while its version is read",
  () =>
    Effect.gen(function* () {
      const { application, root } = yield* openApplication;
      const codex = yield* withCodex(application, root, Option.some("0.153.0"));
      const path =
        (yield* codex.installedHarnesses.resolveCodexForAuthorization())
          .executable.path;
      const swapped = Buffer.concat([
        nativeAgyBytes().subarray(0, 63),
        Buffer.from("x"),
      ]);
      const refused = yield* Effect.flip(
        planCodex({
          ...codex,
          codexVersion: () =>
            Effect.promise(() => writeFile(path, swapped)).pipe(
              Effect.as(Option.some("0.153.0")),
            ),
        }),
      );
      expect(refused.code).toBe("resource_not_found");
    }),
);
