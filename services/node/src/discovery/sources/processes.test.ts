import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { writeOpenFile, writeProcess } from "../testing/fixtures.js";

import { readAgentProcesses } from "./processes.js";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "maia-proc-"));
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

const read = () =>
  Effect.runPromise(
    FileSystem.FileSystem.pipe(
      Effect.flatMap((fileSystem) => readAgentProcesses(fileSystem, root)),
      Effect.provide(NodeFileSystem.layer),
    ),
  );

describe("reading the process table", () => {
  it("tells the agent command from a word in another command's arguments", async () => {
    await writeProcess(root, 11, ["claude", "--model", "x"]);
    await writeProcess(root, 12, ["node", "--inspect", "/bin/claude"]);
    await writeProcess(root, 13, ["vim", "claude"]);
    await writeProcess(root, 14, ["echo", "codex", "resume", "t1"]);
    await writeProcess(root, 15, ["/opt/codex/codex", "resume", "t2"]);
    await writeProcess(root, 16, ["bun", "/bin/codex", "exec", "resume", "t3"]);
    const processes = await read();
    expect([...(processes?.claude ?? [])].toSorted()).toEqual([11, 12]);
    expect(processes?.codex.map((item) => item.afterCommand)).toEqual([
      ["resume", "t2"],
      ["exec", "resume", "t3"],
    ]);
    expect(processes?.complete).toBe(true);
  });

  it("skips a runtime option's value before it picks the script", async () => {
    await writeProcess(root, 21, [
      "node",
      "--require",
      "preload.cjs",
      "/bin/claude",
    ]);
    await writeProcess(root, 22, [
      "node",
      "--require",
      "/tmp/claude",
      "server.cjs",
    ]);
    await writeProcess(root, 23, [
      "node",
      "-r",
      "x.cjs",
      "--import=y.mjs",
      "/bin/codex",
      "resume",
      "t4",
    ]);
    await writeProcess(root, 24, ["node", "-e", "run()", "claude"]);
    await writeProcess(root, 25, [
      "bun",
      "--preload",
      "p.ts",
      "--",
      "/bin/claude",
    ]);
    const processes = await read();
    expect([...(processes?.claude ?? [])]).toEqual(
      expect.arrayContaining([21, 25]),
    );
    expect(processes?.claude.has(22)).toBe(false);
    expect(processes?.claude.has(24)).toBe(false);
    expect(
      processes?.codex.some(
        (item) => item.afterCommand.join(" ") === "resume t4",
      ),
    ).toBe(true);
  });

  it("consumes the value of --title, --inspect-port, --icu-data-dir and Bun's --config and -c", async () => {
    await writeProcess(root, 31, ["node", "--title", "codex", "-p", "0"]);
    await writeProcess(root, 32, [
      "node",
      "--inspect-port",
      "9229",
      "/bin/claude",
    ]);
    await writeProcess(root, 33, [
      "node",
      "--icu-data-dir",
      "/tmp/claude",
      "server.js",
    ]);
    await writeProcess(root, 34, [
      "bun",
      "--config",
      "bunfig.toml",
      "/bin/claude",
    ]);
    await writeProcess(root, 35, ["bun", "-c", "/tmp/claude", "x.ts"]);
    const processes = await read();
    expect([...(processes?.claude ?? [])]).toEqual(
      expect.arrayContaining([32, 34]),
    );
    [33, 35].forEach((pid) => {
      expect(processes?.claude.has(pid)).toBe(false);
    });
    expect(
      processes?.codex.some((item) => item.afterCommand.includes("0")),
    ).toBe(false);
  });
});

describe("reading open files", () => {
  it("reads at most a fixed number of descriptors per process and per scan", async () => {
    const limited = await mkdtemp(join(tmpdir(), "maia-proc-fd-"));
    try {
      await Promise.all(
        Array.from({ length: 20 }, async (_, process) => {
          const pid = 100 + process;
          await writeProcess(limited, pid, ["codex"]);
          await Promise.all(
            Array.from({ length: 1100 }, (__, fd) =>
              writeOpenFile(limited, pid, `/tmp/f${String(fd)}`),
            ),
          );
        }),
      );
      const links: string[] = [];
      const counted = await Effect.runPromise(
        FileSystem.FileSystem.pipe(
          Effect.flatMap((fileSystem) =>
            readAgentProcesses(
              {
                ...fileSystem,
                readLink: (path) => {
                  links.push(path);
                  return fileSystem.readLink(path);
                },
              },
              limited,
            ),
          ),
          Effect.provide(NodeFileSystem.layer),
        ),
      );
      expect(counted?.codex).toHaveLength(20);
      expect(links.length).toBeLessThanOrEqual(16_384);
      expect(links.length).toBe(16_384);
      const perProcess = Map.groupBy(links, (link) =>
        basename(dirname(dirname(link))),
      );
      expect(Math.max(...[...perProcess.values()].map((l) => l.length))).toBe(
        1024,
      );
    } finally {
      await rm(limited, { force: true, recursive: true });
    }
  }, 60_000);
});
