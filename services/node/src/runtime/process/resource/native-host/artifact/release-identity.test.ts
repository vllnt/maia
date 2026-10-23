import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

import { currentNativeHostPlatform } from "./platform.js";
import {
  embeddedNativeProcessHostDefines,
  type NativeProcessHostReleaseIdentity,
  parseNativeProcessHosts,
  type readEmbeddedNativeProcessHostReleaseIdentity,
  selectNativeProcessHost,
  serializeNativeProcessHosts,
  validateNativeProcessHostReleaseIdentity,
} from "./release-identity.js";

const darwin: NativeProcessHostReleaseIdentity = {
  basename: "maia-process-host-darwin-arm64",
  protocolVersion: 3,
  sha256: "a".repeat(64),
  targetTriple: "darwin-arm64",
};
const linux: NativeProcessHostReleaseIdentity = {
  basename: "maia-process-host-linux-x64",
  protocolVersion: 3,
  sha256: "c".repeat(64),
  targetTriple: "linux-x64",
};
const darwinRow = {
  basename: darwin.basename,
  protocolVersion: 3,
  sha256: darwin.sha256,
  target: "darwin-arm64",
};
const linuxRow = {
  basename: linux.basename,
  protocolVersion: 3,
  sha256: linux.sha256,
  target: "linux-x64",
};
const invalid = "embedded native process-host identity is invalid";

describe("native process-host release identity", () => {
  it("accepts one complete digest-bound identity", () => {
    expect(validateNativeProcessHostReleaseIdentity(darwin)).toEqual(darwin);
  });

  it("requires the native Windows executable suffix", () => {
    const windows = {
      basename: "maia-process-host-win32-x64.exe",
      protocolVersion: 3,
      sha256: "b".repeat(64),
      targetTriple: "win32-x64",
    };
    expect(validateNativeProcessHostReleaseIdentity(windows)).toMatchObject({
      basename: "maia-process-host-win32-x64.exe",
    });
    expect(() =>
      validateNativeProcessHostReleaseIdentity({
        ...windows,
        basename: "maia-process-host-win32-x64",
      }),
    ).toThrow(invalid);
  });

  it("rejects mismatched, mis-versioned and malformed evidence", () => {
    const rejected = [
      { ...darwin, basename: "maia-process-host-win32-x64.exe" },
      { ...darwin, basename: linux.basename },
      { ...darwin, protocolVersion: 2 },
      { ...darwin, sha256: "A".repeat(64) },
      { ...darwin, sha256: "a".repeat(63) },
      { ...darwin, targetTriple: "linux-arm64" },
    ];
    rejected.forEach((identity) => {
      expect(() => validateNativeProcessHostReleaseIdentity(identity)).toThrow(
        invalid,
      );
    });
  });
});

describe("embedded process-host list", () => {
  it("reads one validated identity per target", () => {
    expect(
      parseNativeProcessHosts(JSON.stringify([darwinRow, linuxRow])),
    ).toEqual([darwin, linux]);
  });

  it("rejects duplicate targets, a basename that fits another target and a wrong protocol", () => {
    const rejected = [
      [darwinRow, darwinRow],
      [darwinRow, { ...linuxRow, basename: darwin.basename }],
      [darwinRow, { ...linuxRow, protocolVersion: 2 }],
      [darwinRow, { ...linuxRow, target: "linux-arm64" }],
      [darwinRow, { ...linuxRow, sha256: "nope" }],
      [darwinRow, { ...linuxRow, extra: true }],
      [darwinRow, { ...linuxRow, protocolVersion: "3" }],
      [],
    ];
    rejected.forEach((rows) => {
      expect(() => parseNativeProcessHosts(JSON.stringify(rows))).toThrow(
        invalid,
      );
    });
  });

  it("rejects text that is not a JSON list of rows", () => {
    ["", "not json", "{}", "null", '["darwin-arm64"]'].forEach((json) => {
      expect(() => parseNativeProcessHosts(json)).toThrow(invalid);
    });
  });

  it("serializes sorted by target and checks what it embeds", () => {
    expect(serializeNativeProcessHosts([linux, darwin])).toBe(
      JSON.stringify([darwinRow, linuxRow]),
    );
    expect(serializeNativeProcessHosts([])).toBeUndefined();
    expect(() => serializeNativeProcessHosts([darwin, darwin])).toThrow(
      invalid,
    );
    expect(() =>
      serializeNativeProcessHosts([{ ...linux, protocolVersion: 4 }]),
    ).toThrow(invalid);
  });

  it("binds the one compile-time identity, to undefined when there is no helper", () => {
    expect(Object.keys(embeddedNativeProcessHostDefines())).toEqual([
      "MAIA_NODE_PROCESS_HOSTS",
    ]);
    expect(embeddedNativeProcessHostDefines()).toEqual({
      ["MAIA_NODE_PROCESS_HOSTS"]: "undefined",
    });
    const [define] = Object.values(embeddedNativeProcessHostDefines([darwin]));
    expect(JSON.parse(String(define))).toBe(JSON.stringify([darwinRow]));
  });
});

describe("process-host selection by platform", () => {
  it("returns the helper for the operating system and CPU", () => {
    const identities = [darwin, linux];
    expect(
      selectNativeProcessHost(identities, {
        architecture: "arm64",
        platform: "darwin",
      }),
    ).toBe(darwin);
    expect(
      selectNativeProcessHost(identities, {
        architecture: "x64",
        platform: "linux",
      }),
    ).toBe(linux);
  });

  it("refuses a platform with no shipped helper, naming the platform", () => {
    const unmatched = [
      { architecture: "arm64", platform: "linux" },
      { architecture: "x64", platform: "darwin" },
      { architecture: "x64", platform: "freebsd" },
    ] as const;
    unmatched.forEach((runtime) => {
      expect(() => selectNativeProcessHost([darwin, linux], runtime)).toThrow(
        `No native process host shipped for ${runtime.platform}-${runtime.architecture}; this build carries darwin-arm64, linux-x64.`,
      );
    });
    expect(() =>
      selectNativeProcessHost([darwin], {
        architecture: "x64",
        platform: "linux",
      }),
    ).toThrow("No native process host shipped for linux-x64");
  });
});

type EmbeddedReader = {
  readonly readEmbeddedNativeProcessHostReleaseIdentity: typeof readEmbeddedNativeProcessHostReleaseIdentity;
};

const bundleReader = async (
  defines: Readonly<Record<string, string>>,
): Promise<{ readonly reader: EmbeddedReader; readonly root: string }> => {
  const root = await mkdtemp(join(tmpdir(), "maia-process-host-define-"));
  const outfile = join(root, "identity.mjs");
  await build({
    bundle: true,
    define: defines,
    entryPoints: [
      fileURLToPath(new URL("release-identity.ts", import.meta.url)),
    ],
    format: "esm",
    logLevel: "silent",
    outfile,
    platform: "node",
    target: "node24",
  });
  const reader = (await import(pathToFileURL(outfile).href)) as EmbeddedReader;
  return { reader, root };
};

describe("embedded process-host list in a bundle", () => {
  it("lets a bundle with no helper read the embedded identity without ReferenceError", async () => {
    const { reader, root } = await bundleReader(
      embeddedNativeProcessHostDefines(),
    );
    try {
      expect(
        reader.readEmbeddedNativeProcessHostReleaseIdentity(),
      ).toBeUndefined();
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("reads the helper of the running platform from a bundle that carries several", async () => {
    const { reader, root } = await bundleReader(
      embeddedNativeProcessHostDefines([darwin, linux]),
    );
    try {
      const target = currentNativeHostPlatform()?.targetTriple;
      const expected = [darwin, linux].find(
        (identity) => identity.targetTriple === target,
      );
      if (expected === undefined) {
        expect(() =>
          reader.readEmbeddedNativeProcessHostReleaseIdentity(),
        ).toThrow(
          `No native process host shipped for ${process.platform}-${process.arch}`,
        );
      } else {
        expect(reader.readEmbeddedNativeProcessHostReleaseIdentity()).toEqual(
          expected,
        );
      }
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });

  it("refuses a bundle whose helpers all belong to another platform", async () => {
    const target = currentNativeHostPlatform()?.targetTriple;
    const foreign = [darwin, linux].filter(
      (identity) => identity.targetTriple !== target,
    );
    const { reader, root } = await bundleReader(
      embeddedNativeProcessHostDefines(foreign),
    );
    try {
      expect(() =>
        reader.readEmbeddedNativeProcessHostReleaseIdentity(),
      ).toThrow(
        `No native process host shipped for ${process.platform}-${process.arch}`,
      );
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
});
