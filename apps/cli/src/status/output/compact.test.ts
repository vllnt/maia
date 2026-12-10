import assert from "node:assert/strict";
import test from "node:test";

import {
  measured,
  NODE_STATUS,
  twoTreeStatus,
  unmeasured,
} from "../../testing/node-status.js";

import { projectStatusResult, sumObservationWarningTrees } from "./compact.js";
import { formatHumanStatus } from "./human.js";

void test("status projects the Node's warning and leaves unreported RAM unknown", () => {
  const hostHealth = {
    cpuCores: 8,
    cpuUsedPercent: 0,
    diskFreeGib: 4,
    diskFreePercent: 8,
    diskTotalGib: 50,
    loadPerCpu: 0.25,
    observedAt: "2026-12-07T12:00:00.000Z",
    pressure: { level: "warn", resources: ["disk"] },
  } as const;
  const node = { ...NODE_STATUS, hostHealth };
  assert.deepEqual(projectStatusResult(node).hostHealth, hostHealth);
  assert.equal(projectStatusResult(NODE_STATUS).hostHealth, undefined);
  const text = formatHumanStatus({ command: "status", node });
  assert.match(text, /host pressure: warn \(disk\)/u);
  assert.match(text, /CPU: 0% used, 0\.25 load\/core, 8 cores/u);
  assert.match(text, /RAM available: unknown, unknown of unknown/u);
  assert.match(text, /State disk free: 8%, 4\.0 GiB of 50\.0 GiB/u);
});

void test("compact status keeps legacy readings when pressure detail is unavailable", () => {
  const host = {
    diskFreePercent: 18,
    loadPerCpu: 0.5,
    memoryAvailablePercent: 25,
    observedAt: "2026-12-07T12:00:00.000Z",
  };
  const node = { ...NODE_STATUS, host };
  const text = formatHumanStatus({ command: "status", node });
  assert.match(text, /CPU: 0\.50 load\/core, unknown cores$/mu);
  const status = projectStatusResult(node);
  assert.deepEqual(status.host, host);
  assert.equal(status.hostHealth, undefined);
});

void test("aggregates observation warningTrees without inventing samples", () => {
  const node = twoTreeStatus(
    {
      cpuTimeMilliseconds: measured(1, 1),
      observedPeakRssBytes: measured(4, 2),
    },
    { nextStep: "inspect_observed_pressure", pressure: "observed_pressure" },
  );
  const { observations } = node.processResources;
  assert.equal(sumObservationWarningTrees(observations), 3);
  const unsampled = {
    ...observations,
    ioReadBytes: unmeasured("unavailable_not_declared"),
  };
  assert.equal(sumObservationWarningTrees(unsampled), 3);
  assert.equal(projectStatusResult(node).processResources.warningTrees, 3);
});

void test("compact status carries retention only when the Node reports it", () => {
  const events = { checkpointBlocked: true, excessBytes: 5, oldestAgeMs: 9 };
  const without = projectStatusResult(NODE_STATUS);
  assert.equal("events" in without.storage, false);
  const withEvents = projectStatusResult({
    ...NODE_STATUS,
    storage: { ...NODE_STATUS.storage, events },
  });
  assert.deepEqual(withEvents.storage.events, events);
});

void test("human status shows retention only when the Node reports it", () => {
  const plain = formatHumanStatus({ command: "status", node: NODE_STATUS });
  assert.equal(plain.includes("events:"), false);
  const text = formatHumanStatus({
    command: "status",
    node: {
      ...NODE_STATUS,
      storage: {
        ...NODE_STATUS.storage,
        events: {
          checkpointBlocked: true,
          excessBytes: 5,
          oldestAgeMs: 15 * 86_400_000,
        },
      },
    },
  });
  assert.match(text, /events: history reaches back 15 days/u);
  assert.match(text, /events: 5 bytes over the size limit/u);
  assert.match(text, /events: checkpoint blocked/u);
});

const renderAge = (oldestAgeMs: number): string =>
  formatHumanStatus({
    command: "status",
    node: {
      ...NODE_STATUS,
      storage: {
        ...NODE_STATUS.storage,
        events: { checkpointBlocked: false, excessBytes: 0, oldestAgeMs },
      },
    },
  });

void test("human status words young history and hides a clear checkpoint", () => {
  assert.match(renderAge(86_400_000), /history reaches back 1 day$/mu);
  assert.match(renderAge(3_600_000), /history reaches back less than a day/u);
  assert.equal(renderAge(86_400_000).includes("checkpoint blocked"), false);
  assert.equal(renderAge(86_400_000).includes("over the size limit"), false);
});

void test("compact status preserves effective admission caps without inventing older Node values", () => {
  const admissionCaps = {
    defaultAccountSessions: 12,
    maximumActiveSessions: 32,
  };
  assert.deepEqual(
    projectStatusResult({ ...NODE_STATUS, admissionCaps }).admissionCaps,
    admissionCaps,
  );
  assert.equal("admissionCaps" in projectStatusResult(NODE_STATUS), false);
});
