import { spawn } from "node:child_process";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { OwnedProcessTreeTermination } from "./owned-tree.js";

const DEADLINE_MS = 5000;

const withDeadline = async <TValue>(
  promise: Promise<TValue>,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("The process-tree fixture timed out."));
        }, DEADLINE_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForExit = (
  child: ReturnType<typeof spawn>,
): Promise<null | number> =>
  child.exitCode === null
    ? new Promise((resolve) => child.once("exit", resolve))
    : Promise.resolve(child.exitCode);

const waitForClose = (child: ReturnType<typeof spawn>): Promise<void> =>
  new Promise((resolve) =>
    child.once("close", () => {
      resolve();
    }),
  );

const readProcessId = (child: ReturnType<typeof spawn>): Promise<number> =>
  new Promise((resolve, reject) => {
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      const processId = Number(output.slice(0, newline));
      if (Number.isSafeInteger(processId) && processId > 0) resolve(processId);
      else reject(new Error("The descendant process identifier is invalid."));
    });
    child.once("error", reject);
  });

describe("owned process tree", () => {
  it("preserves normal childless completion for non-strict owners", async () => {
    const child = spawn(process.execPath, ["--eval", "process.exit(0)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    const termination = new OwnedProcessTreeTermination(child);
    await withDeadline(waitForExit(child));
    await expect(
      Effect.runPromise(termination.effect()),
    ).resolves.toBeUndefined();
  });

  it("does not report clean ownership after an exited leader", async () => {
    const leader = spawn(
      process.execPath,
      [
        "--eval",
        `const { spawn } = require("node:child_process"); const child = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] }); process.stdout.write(String(child.pid) + "\\n", () => process.exit(0));`,
      ],
      {
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const closed = waitForClose(leader);
    let closeObserved = false;
    leader.once("close", () => {
      closeObserved = true;
    });
    const termination = new OwnedProcessTreeTermination(
      leader,
      process.kill,
      true,
    );
    const descendantId = await withDeadline(readProcessId(leader));
    await withDeadline(waitForExit(leader));

    let failure: Awaited<ReturnType<OwnedProcessTreeTermination["run"]>>;
    try {
      failure = await Effect.runPromise(termination.effect());
    } finally {
      if (process.platform === "win32") {
        try {
          process.kill(descendantId, "SIGKILL");
        } catch {
          // The strict owner may have already contained the descendant.
        }
      }
    }
    if (process.platform === "win32") {
      expect(failure).toMatchObject({ code: "resource_cleanup_failed" });
    } else {
      expect(failure).toBeUndefined();
    }
    expect(closeObserved).toBe(true);
    // The descendant inherits the leader's stdout and holds it open for its
    // lifetime. The leader's close event is the bounded termination witness.
    // Linux zombies keep their PID until reaping, making signal zero
    // unsuitable as a liveness check here.
    await withDeadline(closed);
  });

  it.skipIf(process.platform === "win32")(
    "waits for descendant-held stdout close after termination dispatch",
    async () => {
      const leader = spawn(
        process.execPath,
        [
          "--eval",
          `const { spawn } = require("node:child_process"); const child = spawn(process.execPath, ["--eval", "setInterval(() => undefined, 1000)"], { stdio: ["ignore", process.stdout, "ignore"] }); process.stdout.write(String(child.pid) + "\\n", () => process.exit(0));`,
        ],
        {
          detached: true,
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        },
      );
      let terminationDispatched = false;
      const termination = new OwnedProcessTreeTermination(
        leader,
        () => {
          terminationDispatched = true;
        },
        true,
      );
      const descendantId = await withDeadline(readProcessId(leader));
      await withDeadline(waitForExit(leader));
      let settled = false;
      const result = Effect.runPromise(termination.effect()).then((failure) => {
        settled = true;
        return failure;
      });

      try {
        await Promise.resolve();
        expect(terminationDispatched).toBe(true);
        expect(settled).toBe(false);
        process.kill(descendantId, "SIGKILL");
        await expect(withDeadline(result)).resolves.toBeUndefined();
      } finally {
        try {
          process.kill(descendantId, "SIGKILL");
        } catch {
          // The fixture process already closed between checks.
        }
      }
    },
  );
});
