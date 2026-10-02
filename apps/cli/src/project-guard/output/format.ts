import type {
  ProjectGuard,
  ProjectGuardSetResult,
  ProjectGuardShowResult,
} from "@maiaos/sdk";

export type ProjectGuardResult = ProjectGuardSetResult | ProjectGuardShowResult;

/** JSON output is the lossless SDK result; text is one line per guard. */
export type CliProjectGuardResult = {
  readonly command: ProjectGuardResult["method"];
  readonly result: ProjectGuardResult;
};

export const isProjectGuardResult = (result: {
  readonly command: string;
}): result is CliProjectGuardResult =>
  result.command === "project.guard.show" ||
  result.command === "project.guard.set";

const guardLine = (guard: ProjectGuard): string =>
  [
    guard.projectId,
    `source=${guard.source}`,
    `revision=${guard.revision}`,
    `maxDepth=${String(guard.limits.maxDepth)}`,
    `maxLiveChildren=${String(guard.limits.maxLiveChildren)}`,
    `maxMessagesPerMinute=${String(guard.limits.maxMessagesPerMinute)}`,
    `maxLeasesPerSession=${String(guard.limits.maxLeasesPerSession)}`,
  ].join("\t");

export const formatProjectGuardResult = ({
  result,
}: CliProjectGuardResult): string => `${guardLine(result.guard)}\n`;
