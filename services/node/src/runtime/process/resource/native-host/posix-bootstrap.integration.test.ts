import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  directChildPids,
  execFilePromise,
  fileExists,
  fixture,
  launchBody,
  pidExists,
  readPids,
  request,
  supportsDarwinHost,
  waitFor,
} from "../../../../testing/darwin-native-host.js";
import type { RegisteredProcessResourceLaunchRequest } from "../contract/index.js";
import { checkProcessTreeContainment } from "../tree/index.js";

import {
  encodeProcessHostMessage,
  processHostMessageType,
} from "./protocol/index.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

/**
 * A stand-in Node: a shell that starts the host the way the bootstrap does
 * (its artifact on descriptor 3, the vouched target on 4, control on stdin);
 * the test SIGKILLs it. The test process holds the control pipe's write end,
 * so the host never sees it close: the Node's death alone can end the tree.
 */
const standInNodeScript = `"$1" <"$2" >/dev/null 3<"$1" 4<"$3" & echo $! >"$4"; wait`;

const readHostPid = async (path: string): Promise<number | undefined> => {
  const text = (await fileExists(path)) ? await readFile(path, "utf8") : "";
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
};

const startUnderStandInNode = async (
  name: string,
  launchRequest: RegisteredProcessResourceLaunchRequest,
) => {
  const fifo = join(fixture.root, `${name}.fifo`);
  const hostPidFile = join(fixture.root, `${name}.host.pid`);
  await execFilePromise("/usr/bin/mkfifo", ["-m", "600", fifo]);
  const node = spawn(
    "/bin/sh",
    [
      "-c",
      standInNodeScript,
      "sh",
      fixture.hostPath,
      fifo,
      launchRequest.executable,
      hostPidFile,
    ],
    { stdio: "ignore" },
  );
  const control = await open(fifo, "w");
  const nonce = randomBytes(32);
  await control.write(
    Buffer.concat([
      encodeProcessHostMessage(nonce, {
        body: launchBody(launchRequest),
        type: processHostMessageType.launch,
      }),
      encodeProcessHostMessage(nonce, { type: processHostMessageType.start }),
    ]),
  );
  await Effect.runPromise(
    waitFor(async () => (await readHostPid(hostPidFile)) !== undefined),
  );
  const hostPid = await readHostPid(hostPidFile);
  if (hostPid === undefined) throw new Error("The host did not start.");
  const killNode = async () => {
    node.kill("SIGKILL");
    await once(node, "exit");
  };
  return { control, hostPid, killNode };
};

const killSurvivors = (pids: readonly number[]): void => {
  pids.filter(pidExists).forEach((pid) => process.kill(pid, "SIGKILL"));
};

const hostGroup = (hostPid: number) =>
  Effect.runPromise(
    checkProcessTreeContainment({
      kind: "darwin_process_group",
      processGroupId: hostPid,
    }),
  );

describeDarwin("darwin-arm64 host after its Node dies", () => {
  it("ends a cooperative tree, and a descendant that left its group, when its Node dies while another process holds the control pipe", async () => {
    const escapedPidFile = join(fixture.root, "orphaned-escaped.pid");
    const started = await startUnderStandInNode(
      "orphaned-cooperative",
      request(["escape-stubborn", escapedPidFile], {
        selectedTier: "cooperative_multi_pgid",
      }),
    );
    const pids: number[] = [started.hostPid];
    try {
      await Effect.runPromise(waitFor(() => fileExists(escapedPidFile)));
      pids.push(
        ...(await directChildPids(started.hostPid)),
        ...(await Effect.runPromise(readPids(escapedPidFile))),
      );
      expect(pids).toHaveLength(3);
      await expect(hostGroup(started.hostPid)).resolves.toBe("alive");

      await started.killNode();
      // Within the 5-second grace a restarted Node waits on a macOS tree.
      await Effect.runPromise(
        waitFor(() => pids.every((pid) => !pidExists(pid))),
      );
      await expect(hostGroup(started.hostPid)).resolves.toBe("ended");
    } finally {
      await started.control.close();
      killSurvivors(pids);
    }
  }, 15_000);

  it("keeps the host and its group alive after its Node dies while it cannot prove the tree ended", async () => {
    const escapedPidFile = join(fixture.root, "orphaned-unproven.pid");
    const started = await startUnderStandInNode(
      "orphaned-unproven",
      request(["escape", escapedPidFile]),
    );
    const pids: number[] = [started.hostPid];
    try {
      await Effect.runPromise(waitFor(() => fileExists(escapedPidFile)));
      pids.push(...(await Effect.runPromise(readPids(escapedPidFile))));
      await started.killNode();
      // Past the host's 3-second cleanup deadline, after which a host whose
      // Node is alive reports cleanup_unknown and exits.
      await Effect.runPromise(Effect.sleep("4500 millis"));
      expect(pids.every((pid) => pidExists(pid))).toBe(true);
      await expect(hostGroup(started.hostPid)).resolves.toBe("alive");
    } finally {
      await started.control.close();
      killSurvivors(pids);
      await Effect.runPromise(
        waitFor(() => pids.every((pid) => !pidExists(pid))),
      );
    }
  }, 15_000);
});
