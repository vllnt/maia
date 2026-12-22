import type { ChildProcess } from "node:child_process";

import { afterEach } from "vitest";

import {
  BUILT_SESSION_CLEANUP_DEADLINE_MS,
  withSessionTestDeadline,
} from "./built-session-readiness.js";

/**
 * Registers the per-test cleanup of the calling test file and returns the set
 * of child processes it must kill after each test.
 *
 * @returns The set a test adds its spawned children to.
 */
export const useTestChildren = (): Set<ChildProcess> => {
  const children = new Set<ChildProcess>();

  afterEach(async () => {
    await Promise.all(
      [...children].map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        child.kill("SIGKILL");
        try {
          await withSessionTestDeadline(
            new Promise<void>((resolve) => {
              child.once("exit", () => {
                resolve();
              });
            }),
            BUILT_SESSION_CLEANUP_DEADLINE_MS,
            "test child exit",
          );
        } catch {
          return;
        }
      }),
    );
    children.clear();
  });

  return children;
};
