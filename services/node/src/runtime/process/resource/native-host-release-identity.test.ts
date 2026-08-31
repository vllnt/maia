import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import type { readEmbeddedNativeProcessHostReleaseIdentity } from "./native-host-release-identity.js";
import {
  embeddedNativeProcessHostDefines,
  NATIVE_PROCESS_HOST_EMBEDDED_DEFINE_IDENTIFIERS,
  validateNativeProcessHostReleaseIdentity,
} from "./native-host-release-identity.js";

describe("native process-host release identity", () => {
  it("accepts one complete digest-bound identity", () => {
    expect(
      validateNativeProcessHostReleaseIdentity({
        basename: "maia-process-host-darwin-arm64",
        protocolVersion: 3,
        sha256: "a".repeat(64),
        targetTriple: "darwin-arm64",
      }),
    ).toEqual({
      basename: "maia-process-host-darwin-arm64",
      protocolVersion: 3,
      sha256: "a".repeat(64),
      targetTriple: "darwin-arm64",
    });
  });

  it("represents a build with no qualified native artifact explicitly", () => {
    expect(
      validateNativeProcessHostReleaseIdentity({
        basename: undefined,
        protocolVersion: undefined,
        sha256: undefined,
        targetTriple: undefined,
      }),
    ).toBeUndefined();
  });

  it("requires the native Windows executable suffix", () => {
    expect(
      validateNativeProcessHostReleaseIdentity({
        basename: "maia-process-host-win32-x64.exe",
        protocolVersion: 3,
        sha256: "b".repeat(64),
        targetTriple: "win32-x64",
      }),
    ).toMatchObject({ basename: "maia-process-host-win32-x64.exe" });
    expect(() =>
      validateNativeProcessHostReleaseIdentity({
        basename: "maia-process-host-win32-x64",
        protocolVersion: 3,
        sha256: "b".repeat(64),
        targetTriple: "win32-x64",
      }),
    ).toThrow("embedded native process-host identity is invalid");
  });

  it("binds every referenced compile-time identity when the artifact is absent", () => {
    const defines = embeddedNativeProcessHostDefines();
    expect(Object.keys(defines)).toEqual([
      ...NATIVE_PROCESS_HOST_EMBEDDED_DEFINE_IDENTIFIERS,
    ]);
    expect(Object.values(defines)).toEqual(
      NATIVE_PROCESS_HOST_EMBEDDED_DEFINE_IDENTIFIERS.map(() => "undefined"),
    );
  });

  it("lets a missing-identity bundle read the embedded identity without ReferenceError", async () => {
    const root = await mkdtemp(join(tmpdir(), "maia-process-host-define-"));
    const outfile = join(root, "identity.mjs");
    try {
      await build({
        bundle: true,
        define: embeddedNativeProcessHostDefines(),
        entryPoints: [
          fileURLToPath(
            new URL("native-host-release-identity.ts", import.meta.url),
          ),
        ],
        format: "esm",
        logLevel: "silent",
        outfile,
        platform: "node",
        target: "node24",
      });
      const module = (await import(pathToFileURL(outfile).href)) as {
        readonly readEmbeddedNativeProcessHostReleaseIdentity: typeof readEmbeddedNativeProcessHostReleaseIdentity;
      };
      expect(
        module.readEmbeddedNativeProcessHostReleaseIdentity(),
      ).toBeUndefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("rejects partial or mismatched embedded evidence", () => {
    expect(() =>
      validateNativeProcessHostReleaseIdentity({
        basename: "maia-process-host-win32-x64.exe",
        protocolVersion: 3,
        sha256: "b".repeat(64),
        targetTriple: "darwin-arm64",
      }),
    ).toThrow("embedded native process-host identity is invalid");
  });
});
