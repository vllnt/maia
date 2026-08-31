import { execFile } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { MAIA_CONFIG_SCHEMA_ID } from "@maiaos/protocol";
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { configurationPolicy } from "./policy.js";
import {
  configurationWriterInternals,
  restoreUserConfiguration,
  writeUserConfiguration,
} from "./writer.js";

const roots: string[] = [];
const execFilePromise = promisify(execFile);
const writerChildPath = fileURLToPath(
  new URL("../../dist/configuration/writer-child.js", import.meta.url),
);
const writerChildOutputSchema = Schema.Union([
  Schema.Struct({ digest: Schema.String }),
  Schema.Struct({ code: Schema.String }),
]);
const decodeWriterChildOutput = Schema.decodeUnknownSync(
  Schema.fromJsonString(writerChildOutputSchema),
  { onExcessProperty: "error" },
);

const makeRoot = async (): Promise<string> => {
  const parent = await mkdtemp(join(tmpdir(), "maia-config-write-test-"));
  roots.push(parent);
  return join(parent, ".maia");
};

const document = (model: string, padding = 0): string => `{
  "$schema": "${MAIA_CONFIG_SCHEMA_ID}",
  // ${"x".repeat(padding)}
  "runtimes": { "codex": { "model": "${model}" } },
}\n`;

const writeBase = (
  canonicalUserRoot: string,
  contents: string,
  expectedDigest?: string,
) =>
  Effect.runPromise(
    writeUserConfiguration({
      canonicalUserRoot,
      contents,
      destination: { kind: "base" },
      ...(expectedDigest === undefined ? {} : { expectedDigest }),
    }),
  );

const requireBackupId = (backupId: string | undefined): string => {
  if (backupId === undefined) throw new TypeError("Expected a backup receipt.");
  return backupId;
};

const percentile95 = (samples: readonly number[]): number => {
  const ordered = samples.toSorted((left, right) => left - right);
  return (
    ordered[Math.ceil(ordered.length * 0.95) - 1] ?? Number.POSITIVE_INFINITY
  );
};

const updateMany = async (
  root: string,
  remaining: number,
  digest: string,
): Promise<string> => {
  if (remaining === 0) return digest;
  const receipt = await writeBase(root, document(String(remaining)), digest);
  return updateMany(root, remaining - 1, receipt.digest);
};

const childEnvironment = (): NodeJS.ProcessEnv =>
  Object.fromEntries(
    ["SystemRoot", "TEMP", "TMP"].flatMap((name) => {
      const value = process.env[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );

const runWriterProcess = async (
  root: string,
  expectedDigest: string,
  model: string,
) => {
  const result = await execFilePromise(
    process.execPath,
    [writerChildPath, root, expectedDigest, model],
    {
      encoding: "utf8",
      env: childEnvironment(),
      maxBuffer: 64 * 1024,
      timeout: 8000,
    },
  );
  return decodeWriterChildOutput(result.stdout);
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("configuration writer", () => {
  it("creates, backs up, replaces, and restores exact JSONC through real files", async () => {
    const root = await makeRoot();
    const firstContents = document("first");
    const first = await writeBase(root, firstContents);
    const second = await writeBase(root, document("second"), first.digest);
    expect(second.previousDigest).toBe(first.digest);
    const restored = await Effect.runPromise(
      restoreUserConfiguration({
        backupId: requireBackupId(second.backupId),
        canonicalUserRoot: root,
        expectedDigest: second.digest,
      }),
    );
    expect(restored.digest).toBe(first.digest);
    expect(await readFile(join(root, "config.jsonc"), "utf8")).toBe(
      firstContents,
    );
    if (process.platform !== "win32") {
      const metadata = await lstat(join(root, "config.jsonc"));
      expect(metadata.mode & 0o077).toBe(0);
    }
  });

  it("rejects stale expected digests without changing the destination", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    await expect(
      writeBase(root, document("stale"), "0".repeat(64)),
    ).rejects.toMatchObject({ code: "configuration_conflict" });
    expect(await readFile(join(root, "config.jsonc"), "utf8")).toBe(
      document("first"),
    );
    expect(first.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("rejects oversized content and paths before filesystem mutation", async () => {
    const root = await makeRoot();
    await expect(
      writeBase(root, "x".repeat(configurationPolicy.maximumFileBytes + 1)),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
    await expect(lstat(root)).rejects.toMatchObject({ code: "ENOENT" });

    await expect(
      writeBase(
        "x".repeat(configurationPolicy.maximumPathBytes + 1),
        document("bounded"),
      ),
    ).rejects.toMatchObject({ code: "configuration_invalid" });
  });

  it("rolls back a real replacement when post-rename verification work fails", async () => {
    const root = await makeRoot();
    const firstContents = document("first");
    const first = await writeBase(root, firstContents);
    const attempted = configurationWriterInternals.writeWithHooks(
      {
        canonicalUserRoot: root,
        contents: document("second"),
        destination: { kind: "base" },
        expectedDigest: first.digest,
      },
      {
        afterPhase: (phase) => {
          if (phase === "destination_replaced") throw new Error("injected");
        },
      },
    );
    await expect(Effect.runPromise(attempted)).rejects.toMatchObject({
      code: "configuration_write_failed",
    });
    expect(await readFile(join(root, "config.jsonc"), "utf8")).toBe(
      firstContents,
    );
    const entries = await readdir(root);
    expect(
      entries.some((entry) => entry.startsWith(".maia-config-write-")),
    ).toBe(false);
  });

  it("preserves recovery evidence when the replaced destination changes again", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    const attempted = configurationWriterInternals.writeWithHooks(
      {
        canonicalUserRoot: root,
        contents: document("second"),
        destination: { kind: "base" },
        expectedDigest: first.digest,
      },
      {
        afterPhase: async (phase) => {
          if (phase !== "destination_replaced") return;
          await writeFile(join(root, "config.jsonc"), document("external"), {
            mode: 0o600,
          });
          throw new Error("injected drift");
        },
      },
    );
    await expect(Effect.runPromise(attempted)).rejects.toMatchObject({
      code: "configuration_recovery_required",
    });
    const backups = await readdir(join(root, "backups", "config"));
    expect(backups).toHaveLength(1);
    expect(await readFile(join(root, "config.jsonc"), "utf8")).toBe(
      document("external"),
    );
  });

  it("serializes concurrent writers with a process-owned root lock", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    const entered = Promise.withResolvers<boolean>();
    const release = Promise.withResolvers<boolean>();
    const held = Effect.runPromise(
      configurationWriterInternals.writeWithHooks(
        {
          canonicalUserRoot: root,
          contents: document("held"),
          destination: { kind: "base" },
          expectedDigest: first.digest,
        },
        {
          afterPhase: async (phase) => {
            if (phase !== "temporary_file_synced") return;
            entered.resolve(true);
            await release.promise;
          },
        },
      ),
    );
    await entered.promise;
    await expect(
      writeBase(root, document("contender"), first.digest),
    ).rejects.toMatchObject({ code: "configuration_conflict" });
    release.resolve(true);
    const receipt = await held;
    expect(await readFile(join(root, "config.jsonc"), "utf8")).toBe(
      document("held"),
    );
    expect(receipt.previousDigest).toBe(first.digest);
  });

  it("cleans interrupted claims and enforces bounded backup retention", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    const backupRoot = join(root, "backups", "config");
    await mkdir(backupRoot, { mode: 0o700, recursive: true });
    const claim = join(backupRoot, `.claim-${"a".repeat(32)}`);
    await mkdir(claim, { mode: 0o700 });
    await writeFile(join(claim, "document.jsonc"), document("partial"), {
      mode: 0o600,
    });
    await updateMany(
      root,
      configurationPolicy.maximumBackups + 5,
      first.digest,
    );
    const entries = await readdir(backupRoot);
    expect(entries).toHaveLength(configurationPolicy.maximumBackups);
    expect(entries.some((entry) => entry.startsWith(".claim-"))).toBe(false);
  });

  it("fails closed when retained backup content no longer matches its manifest", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    const second = await writeBase(root, document("second"), first.digest);
    const backupPath = join(
      root,
      "backups",
      "config",
      requireBackupId(second.backupId),
      "document.jsonc",
    );
    await writeFile(backupPath, document("other"), { mode: 0o600 });

    await expect(
      Effect.runPromise(
        restoreUserConfiguration({
          backupId: requireBackupId(second.backupId),
          canonicalUserRoot: root,
          expectedDigest: second.digest,
        }),
      ),
    ).rejects.toMatchObject({ code: "configuration_recovery_required" });
  });

  it("admits one of eight contending real writer processes", async () => {
    const root = await makeRoot();
    const first = await writeBase(root, document("first"));
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        runWriterProcess(root, first.digest, `process-${String(index)}`),
      ),
    );
    expect(results.filter((result) => "digest" in result)).toHaveLength(1);
    expect(
      results.filter(
        (result) =>
          "code" in result && result.code === "configuration_conflict",
      ),
    ).toHaveLength(7);
  });

  it.runIf(process.platform !== "win32")(
    "rejects symbolic destinations and hard-linked backup content",
    async () => {
      const symlinkParent = await mkdtemp(
        join(tmpdir(), "maia-config-root-link-"),
      );
      roots.push(symlinkParent);
      const targetRoot = join(symlinkParent, "target");
      const linkedUserRoot = join(symlinkParent, ".maia");
      await mkdir(targetRoot, { mode: 0o755 });
      await chmod(targetRoot, 0o755);
      await symlink(targetRoot, linkedUserRoot);
      await expect(
        writeBase(linkedUserRoot, document("unsafe-root")),
      ).rejects.toMatchObject({ code: "configuration_invalid" });
      const targetMetadata = await lstat(targetRoot);
      expect(targetMetadata.mode & 0o077).toBe(0o055);

      const linkedRoot = await makeRoot();
      await mkdir(linkedRoot, { mode: 0o700 });
      const outside = join(linkedRoot, "..", "outside.jsonc");
      await writeFile(outside, document("outside"), { mode: 0o600 });
      await symlink(outside, join(linkedRoot, "config.jsonc"));
      await expect(
        writeBase(linkedRoot, document("unsafe")),
      ).rejects.toMatchObject({
        code: "configuration_invalid",
      });

      const backupRoot = await makeRoot();
      const first = await writeBase(backupRoot, document("first"));
      const second = await writeBase(
        backupRoot,
        document("second"),
        first.digest,
      );
      const backupPath = join(
        backupRoot,
        "backups",
        "config",
        requireBackupId(second.backupId),
        "document.jsonc",
      );
      await link(backupPath, join(backupRoot, "backup-hardlink.jsonc"));
      await expect(
        Effect.runPromise(
          restoreUserConfiguration({
            backupId: requireBackupId(second.backupId),
            canonicalUserRoot: backupRoot,
            expectedDigest: second.digest,
          }),
        ),
      ).rejects.toMatchObject({ code: "configuration_recovery_required" });
    },
  );

  it.runIf(process.env.MAIA_NODE_RUN_CONFIGURATION_PERFORMANCE === "1")(
    "keeps durable 4 KiB writes within the local p95 budget",
    async () => {
      const root = await makeRoot();
      const initial = await writeBase(root, document("0", 3900));
      const run = async (
        index: number,
        digest: string,
        samples: readonly number[] = [],
      ): Promise<readonly number[]> => {
        if (index === 30) return samples;
        const startedAt = performance.now();
        const receipt = await writeBase(
          root,
          document(String(index + 1), 3900),
          digest,
        );
        return run(index + 1, receipt.digest, [
          ...samples,
          performance.now() - startedAt,
        ]);
      };
      const samples = await run(0, initial.digest);
      const p95Ms = percentile95(samples);
      process.stdout.write(
        `${JSON.stringify({ budgetMs: configurationPolicy.writeLatencyP95BudgetMs, p95Ms, samplesMs: samples })}\n`,
      );
      expect(p95Ms).toBeLessThanOrEqual(
        configurationPolicy.writeLatencyP95BudgetMs,
      );
    },
  );
});
