import { expect, test } from "vitest";

import {
  localUnqualifiedReferenceClass,
  observeStartupLoadAverage,
  standardMacosReferenceClass,
  startupEvidenceRerunPolicy,
  validateStartupReference,
} from "./startup-reference.mjs";

const sha = "a".repeat(40);
const standardReference = {
  architecture: "arm64",
  artifactName: `node-startup-${sha}-2`,
  cpuCount: 3,
  cpuModel: "Apple M1 (Virtual)",
  githubActions: "true",
  githubRepository: "vllnt/maia-os",
  githubRunId: "123456",
  githubServerUrl: "https://github.com",
  githubSha: sha,
  loadAverageStatus: "observed",
  memoryBytes: 7 * 1024 * 1024 * 1024,
  platform: "darwin",
  referenceClass: standardMacosReferenceClass,
  runAttempt: "2",
  runnerArchitecture: "ARM64",
  runnerEnvironment: "github-hosted",
  runnerImage: "macos15",
  runnerImageVersion: "20260715.0234.1",
  runnerOperatingSystem: "macOS",
  runUrl: "https://github.com/vllnt/maia-os/actions/runs/123456",
  sourceRevision: sha,
};

test("accepts the documented standard macOS reference class", () => {
  expect(validateStartupReference(standardReference)).toEqual({
    qualified: true,
    runAttempt: 2,
  });
});

test("keeps local measurements explicitly unqualified", () => {
  expect(
    validateStartupReference({
      ...standardReference,
      referenceClass: localUnqualifiedReferenceClass,
      runAttempt: "0",
    }),
  ).toEqual({ qualified: false, runAttempt: 0 });
});

test.each([
  ["missing hosted identity", { runnerEnvironment: "" }],
  ["self-hosted identity", { runnerEnvironment: "self-hosted" }],
  ["placeholder image", { runnerImageVersion: "unavailable" }],
  ["malformed image version", { runnerImageVersion: "20260715.0234" }],
  ["wrong image", { runnerImage: "macos14" }],
  ["missing attempt", { runAttempt: "0" }],
  ["mislabeled revision", { sourceRevision: "b".repeat(40) }],
  ["mislabeled artifact", { artifactName: "node-startup-forged-2" }],
  [
    "mislabeled run",
    { runUrl: "https://github.com/vllnt/maia-os/actions/runs/1" },
  ],
  ["larger runner CPU", { cpuCount: 5 }],
  ["larger runner memory", { memoryBytes: 14 * 1024 * 1024 * 1024 }],
  ["different Apple CPU", { cpuModel: "Apple M2 (Virtual)" }],
  ["unavailable host load", { loadAverageStatus: "unavailable" }],
])("rejects %s", (_name, override) => {
  expect(() =>
    validateStartupReference({ ...standardReference, ...override }),
  ).toThrow("The startup benchmark reference class is invalid.");
});

test("rejects unknown reference classes and noncanonical attempts", () => {
  expect(() =>
    validateStartupReference({
      ...standardReference,
      referenceClass: "github-hosted-standard-macos-latest",
    }),
  ).toThrow("The startup benchmark reference class is invalid.");
  expect(() =>
    validateStartupReference({
      ...standardReference,
      referenceClass: localUnqualifiedReferenceClass,
      runAttempt: "01",
    }),
  ).toThrow("The startup benchmark reference class is invalid.");
});

test("records host load as observed on Darwin/Linux and unavailable elsewhere", () => {
  expect(observeStartupLoadAverage("darwin", [0.1, 0.2, 0.3])).toEqual({
    fifteen: 0.3,
    five: 0.2,
    one: 0.1,
    status: "observed",
  });
  expect(observeStartupLoadAverage("linux", [1, 2, 3]).status).toBe("observed");
  expect(observeStartupLoadAverage("win32", [0, 0, 0])).toEqual({
    reason: "platform_unsupported",
    status: "unavailable",
  });
  expect(observeStartupLoadAverage("darwin", [Number.NaN, 0, 0]).status).toBe(
    "unavailable",
  );
});

test("keeps a non-retroactive rerun policy", () => {
  expect(startupEvidenceRerunPolicy).toEqual({
    hardGateFailureRemainsFailure: true,
    referenceRequiresObservedHostLoad: true,
    retryDoesNotReclassifyPriorFailure: true,
  });
});
