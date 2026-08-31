import { loadavg } from "node:os";
import process from "node:process";

const gibibyte = 1024 * 1024 * 1024;

export const localUnqualifiedReferenceClass = "local-unqualified";
export const standardMacosReferenceClass =
  "github-hosted-standard-macos-15-arm64";
export const startupEvidenceSchemaVersion = "maia.benchmark/node-startup-v5";
export const startupEvidenceRerunPolicy = Object.freeze({
  hardGateFailureRemainsFailure: true,
  referenceRequiresObservedHostLoad: true,
  retryDoesNotReclassifyPriorFailure: true,
});

const githubRepositoryPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const githubRunIdPattern = /^[1-9][0-9]*$/u;
const githubShaPattern = /^[0-9a-f]{40}$/u;
const imageVersionPattern = /^[0-9]{8}\.[0-9]+\.[0-9]+$/u;
const standardMacosCpuModelPattern = /^Apple M1(?: \(Virtual\))?$/u;

/**
 * @typedef {Readonly<{
 *   architecture: string,
 *   artifactName: string,
 *   cpuCount: number,
 *   cpuModel: string,
 *   githubActions: string,
 *   githubRepository: string,
 *   githubRunId: string,
 *   githubServerUrl: string,
 *   githubSha: string,
 *   loadAverageStatus: string,
 *   memoryBytes: number,
 *   platform: string,
 *   referenceClass: string,
 *   runAttempt: string,
 *   runnerArchitecture: string,
 *   runnerEnvironment: string,
 *   runnerImage: string,
 *   runnerImageVersion: string,
 *   runnerOperatingSystem: string,
 *   runUrl: string,
 *   sourceRevision: string,
 * }>} StartupReferenceInput
 */

/**
 * @typedef {Readonly<{
 *   five: number,
 *   fifteen: number,
 *   one: number,
 *   status: "observed",
 * }> | Readonly<{
 *   reason: "platform_unsupported",
 *   status: "unavailable",
 * }>} StartupLoadAverage
 */

/**
 * Host-load samples are trustworthy on Darwin and Linux. Other platforms
 * record `unavailable` rather than fabricating zeroes.
 *
 * @param {string} [platform]
 * @param {readonly number[]} [averages]
 * @returns {StartupLoadAverage}
 */
export const observeStartupLoadAverage = (
  platform = process.platform,
  averages = loadavg(),
) => {
  const one = averages[0];
  const five = averages[1];
  const fifteen = averages[2];
  if (platform !== "darwin" && platform !== "linux") {
    return { reason: "platform_unsupported", status: "unavailable" };
  }
  if (
    typeof one !== "number" ||
    typeof five !== "number" ||
    typeof fifteen !== "number" ||
    !Number.isFinite(one) ||
    !Number.isFinite(five) ||
    !Number.isFinite(fifteen)
  ) {
    return { reason: "platform_unsupported", status: "unavailable" };
  }
  return { fifteen, five, one, status: "observed" };
};

/** @param {string} value */
const parseCanonicalNonNegativeInteger = (value) => {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(value)) return false;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : false;
};

/** @param {StartupReferenceInput} input */
const hasHostedGithubIdentity = (input) =>
  input.githubActions === "true" &&
  input.runnerEnvironment === "github-hosted" &&
  input.runnerOperatingSystem === "macOS" &&
  input.runnerArchitecture === "ARM64" &&
  input.githubServerUrl === "https://github.com" &&
  githubRepositoryPattern.test(input.githubRepository) &&
  githubRunIdPattern.test(input.githubRunId) &&
  githubShaPattern.test(input.githubSha);

/** @param {StartupReferenceInput} input */
const hasStandardMacosHardware = (input) =>
  input.runnerImage === "macos15" &&
  imageVersionPattern.test(input.runnerImageVersion) &&
  input.platform === "darwin" &&
  input.architecture === "arm64" &&
  input.cpuCount === 3 &&
  standardMacosCpuModelPattern.test(input.cpuModel) &&
  Number.isSafeInteger(input.memoryBytes) &&
  input.memoryBytes >= 6 * gibibyte &&
  input.memoryBytes < 8 * gibibyte;

/** @param {StartupReferenceInput} input @param {number} runAttempt */
const hasMatchingRunIdentity = (input, runAttempt) =>
  input.sourceRevision === input.githubSha &&
  runAttempt >= 1 &&
  input.runUrl ===
    `${input.githubServerUrl}/${input.githubRepository}/actions/runs/${input.githubRunId}` &&
  input.artifactName === `node-startup-${input.githubSha}-${input.runAttempt}`;

/** @param {StartupReferenceInput} input */
export const validateStartupReference = (input) => {
  const runAttempt = parseCanonicalNonNegativeInteger(input.runAttempt);
  if (runAttempt === false) {
    throw new Error("The startup benchmark reference class is invalid.");
  }
  if (input.referenceClass === localUnqualifiedReferenceClass) {
    return { qualified: false, runAttempt };
  }
  if (input.referenceClass !== standardMacosReferenceClass) {
    throw new Error("The startup benchmark reference class is invalid.");
  }

  const isStandardMacosReference =
    hasHostedGithubIdentity(input) &&
    hasMatchingRunIdentity(input, runAttempt) &&
    hasStandardMacosHardware(input) &&
    input.loadAverageStatus === "observed";
  if (!isStandardMacosReference) {
    throw new Error("The startup benchmark reference class is invalid.");
  }
  return { qualified: true, runAttempt };
};
