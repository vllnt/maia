import { EXECUTOR_IDS } from "@maiaos/protocol/executor";

import type { ExecutorKind, Machine, SessionRow } from "../../..";

/**
 * The machines of the sample Workspace: neutral names, one offline, and one
 * that lacks an executor so the picker can show a disabled choice.
 */
export const MACHINES: readonly Machine[] = [
  {
    executors: [
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
      EXECUTOR_IDS.maiaAgent,
    ],
    id: "studio-mac",
    load: 0.42,
    name: "studio-mac",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.maiaAgent],
    id: "build-linux-1",
    load: 0.78,
    name: "build-linux-1",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode, EXECUTOR_IDS.codex],
    id: "cloud-sandbox",
    load: 0.15,
    name: "cloud-sandbox",
    online: true,
  },
  {
    executors: [EXECUTOR_IDS.claudeCode],
    id: "lab-mini",
    load: 0,
    name: "lab-mini",
    online: false,
  },
];

export const machineIn = (id: string): Machine => {
  const found = MACHINES.find((machine) => machine.id === id);
  if (found === undefined) throw new Error(`No sample machine ${id}.`);
  return found;
};

/** The protocol executor id and the machine a sample row of each neutral kind runs on. */
export const RUNS_ON: Readonly<
  Record<
    ExecutorKind,
    { readonly executorId: string; readonly machine: Machine }
  >
> = {
  alpha: {
    executorId: EXECUTOR_IDS.claudeCode,
    machine: machineIn("studio-mac"),
  },
  beta: { executorId: EXECUTOR_IDS.codex, machine: machineIn("cloud-sandbox") },
  gamma: {
    executorId: EXECUTOR_IDS.maiaAgent,
    machine: machineIn("build-linux-1"),
  },
};

/** The Session on its executor's sample machine, unless it names one itself. */
export const placed = (session: SessionRow): SessionRow => ({
  ...RUNS_ON[session.executor],
  ...session,
});
