import { type FSWatcher, watch } from "node:fs";
import { access, realpath, rm } from "node:fs/promises";
import { join } from "node:path";

import {
  type BuiltSessionNode,
  withSessionTestDeadline,
} from "./built-session-node.js";

const PROCESS_DEADLINE_MS = 8000;
const activationBarrierName = (sessionId: string): string =>
  `session-activation-${sessionId}.barrier`;

export const waitForSessionActivationBarrier = async (
  node: BuiltSessionNode,
  sessionId: string,
): Promise<void> =>
  waitForSessionTestFile(node, activationBarrierName(sessionId));

export const waitForSessionTurnBarrier = async (
  node: BuiltSessionNode,
  turnId: string,
  deadlineMilliseconds = PROCESS_DEADLINE_MS,
): Promise<void> =>
  waitForSessionTestFile(
    node,
    `session-turn-${turnId}.barrier`,
    deadlineMilliseconds,
  );

export const waitForSessionTurnRunningBarrier = async (
  node: BuiltSessionNode,
  turnId: string,
): Promise<void> =>
  waitForSessionTestFile(node, `session-turn-running-${turnId}.barrier`);

const nodeErrorCode = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

const normalizeWaitError = (error: unknown): Error =>
  error instanceof Error ? error : new Error("The file watcher failed.");

const waitForPath = (watcher: FSWatcher, path: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const inspect = (): void => {
      void access(path).then(resolve, (error: unknown) => {
        if (nodeErrorCode(error) !== "ENOENT") {
          reject(normalizeWaitError(error));
        }
      });
    };
    watcher.on("change", inspect);
    watcher.on("error", reject);
    inspect();
  });

export const waitForSessionTestFile = async (
  node: BuiltSessionNode,
  fileName: string,
  deadlineMilliseconds = PROCESS_DEADLINE_MS,
): Promise<void> => {
  const directory = await realpath(node.runtimeDirectory);
  const path = join(directory, fileName);
  const watcher = watch(directory);
  try {
    await withSessionTestDeadline(
      waitForPath(watcher, path),
      deadlineMilliseconds,
      `session test file ${fileName}`,
    );
  } finally {
    watcher.close();
  }
};

export const removeSessionActivationBarrier = (
  node: BuiltSessionNode,
  sessionId: string,
): Promise<void> =>
  rm(join(node.runtimeDirectory, activationBarrierName(sessionId)), {
    force: true,
  });
