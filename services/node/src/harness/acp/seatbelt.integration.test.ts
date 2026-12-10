import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem } from "effect";
import { describe, expect, it } from "vitest";

import { helperEnvironment } from "../../runtime/process/resource/native-host/index.js";
import {
  encodeProcessHostMessage,
  processHostMessageType,
} from "../../runtime/process/resource/native-host/protocol/index.js";
import {
  fileExists,
  fixture,
  launchBody,
  request,
  supportsDarwinHost,
} from "../../testing/darwin-native-host.js";
import { waitFor } from "../../testing/fixture-wait.js";

import { acpDarwinSeatbelt } from "./seatbelt.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

/** A worktree with a tracked file and `.git`, a scratch folder and a secret in its own folder, under one new folder. */
const layout = async (name: string) => {
  const base = await mkdtemp(join(fixture.root, `${name}-`));
  const parent = join(base, "parent");
  const worktree = join(parent, "tree");
  const scratch = join(base, "scratch");
  const secret = join(base, "vault", "secret");
  await mkdir(join(worktree, ".git"), { recursive: true });
  await mkdir(join(base, "vault"));
  await mkdir(scratch);
  await writeFile(join(worktree, "tracked"), "tracked\n");
  await writeFile(secret, "secret\n");
  return { parent, scratch, secret, worktree };
};

/**
 * Starts the built helper the way the bootstrap does (its artifact on
 * descriptor 3, the vouched target on 4), with the environment the Node
 * gives it, and launches the target with `arguments_`.
 */
const runHelper = async (
  environment: Readonly<Record<string, string>>,
  arguments_: readonly string[],
  workingDirectory: string,
) => {
  const artifact = await open(fixture.hostPath, "r");
  const target = await open(fixture.target.executablePath, "r");
  const helper = spawn(fixture.hostPath, [], {
    env: environment,
    stdio: ["pipe", "pipe", "ignore", artifact.fd, target.fd],
  });
  const output: Buffer[] = [];
  helper.stdout?.on("data", (chunk: Buffer) => output.push(chunk));
  const nonce = randomBytes(32);
  helper.stdin?.write(
    Buffer.concat([
      encodeProcessHostMessage(nonce, {
        body: launchBody(request(arguments_, { workingDirectory })),
        type: processHostMessageType.launch,
      }),
      encodeProcessHostMessage(nonce, { type: processHostMessageType.start }),
    ]),
  );
  await Promise.all([artifact.close(), target.close()]);
  return {
    output: () => Buffer.concat(output).toString("latin1"),
    stop: () => helper.kill("SIGKILL"),
  };
};

/** Runs the target's Seatbelt probe and returns `seatbelt:<escaped>:<allowed>`. */
const probe = async (name: string, sandboxed: boolean) => {
  const paths = await layout(name);
  const seatbelt = await FileSystem.FileSystem.use((fs) =>
    acpDarwinSeatbelt(fs, paths.worktree, [paths.secret]),
  ).pipe(Effect.provide(NodeFileSystem.layer), Effect.runPromise);
  const helper = await runHelper(
    sandboxed
      ? helperEnvironment(
          { targetTriple: "darwin-arm64" },
          { darwinSeatbelt: seatbelt, owner: { kind: "antigravity-session" } },
        )
      : {},
    [
      "seatbelt",
      paths.worktree,
      join(paths.worktree, ".git"),
      paths.parent,
      paths.secret,
      paths.scratch,
    ],
    paths.worktree,
  );
  const result = join(paths.scratch, "result");
  try {
    await Effect.runPromise(waitFor(() => fileExists(result)));
    const text = await readFile(result, "utf8");
    return text.trim();
  } finally {
    helper.stop();
  }
};

describeDarwin(
  "an ACP tree under its Seatbelt profile on macOS (ACP-2)",
  () => {
    it("lets the kernel refuse every worktree, .git, ancestor, hard link and secret access the profile names, and keeps reads and scratch writes", async () => {
      // Without the profile every probe gets through, so each bit below is live.
      await expect(probe("seatbelt-open", false)).resolves.toBe(
        "seatbelt:255:3",
      );
      await expect(probe("seatbelt-closed", true)).resolves.toBe(
        "seatbelt:0:3",
      );
    });

    it("launches nothing when the kernel refuses the profile", async () => {
      const paths = await layout("seatbelt-refused");
      const marker = join(paths.scratch, "marker");
      const helper = await runHelper(
        helperEnvironment(
          { targetTriple: "darwin-arm64" },
          {
            darwinSeatbelt: {
              parameters: { ["ROOT_0"]: paths.worktree },
              profile: "(version 1)\n(deny",
            },
            owner: { kind: "antigravity-session" },
          },
        ),
        ["marker", marker],
        paths.worktree,
      );
      try {
        await Effect.runPromise(
          waitFor(() => helper.output().includes("seatbelt_failed")),
        );
        expect(await fileExists(marker)).toBe(false);
      } finally {
        helper.stop();
      }
    });
  },
);
