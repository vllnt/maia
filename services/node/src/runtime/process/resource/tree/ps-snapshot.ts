import { Predicate } from "effect";

import { processResourcePolicy } from "../contract/index.js";

export class PsSnapshotParseError extends TypeError {
  constructor(
    readonly reason: "sampler_output_invalid" | "sampler_output_limit",
  ) {
    super(reason);
    this.name = "PsSnapshotParseError";
  }
}

export type PsProcessRow = {
  readonly cpuTimeMilliseconds: number;
  readonly processGroupId: number;
  readonly processId: number;
  readonly residentBytes: number;
};

const cpuTimePattern =
  /^(?:(?<days>[0-9]+)-)?(?:(?<hours>[0-9]+):)?(?<minutes>[0-9]+):(?<seconds>[0-9]+(?:\.[0-9]+)?)$/u;

const parseCpuTime = (value: string): number | undefined => {
  const match = cpuTimePattern.exec(value);
  if (match?.groups === undefined) return;
  const days = Number(match.groups.days ?? 0);
  const hours = Number(match.groups.hours ?? 0);
  const minutes = Number(match.groups.minutes);
  const seconds = Number(match.groups.seconds);
  if (
    ![days, hours, minutes, seconds].every(Number.isFinite) ||
    (match.groups.hours !== undefined && minutes > 59) ||
    seconds >= 60
  ) {
    return;
  }
  const milliseconds = Math.round(
    (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000,
  );
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
};

const parseInteger = (value: string): number | undefined => {
  if (!/^[0-9]+$/u.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const hasFourFields = (
  fields: readonly string[],
): fields is readonly [string, string, string, string] => fields.length === 4;

const parseRow = (line: string): PsProcessRow | undefined => {
  const fields = line.trim().split(/\s+/u);
  if (!hasFourFields(fields)) return;
  const [pidText, groupText, rssText, cpuText] = fields;
  const processId = parseInteger(pidText);
  const processGroupId = parseInteger(groupText);
  const residentKilobytes = parseInteger(rssText);
  const cpuTimeMilliseconds = parseCpuTime(cpuText);
  if (
    processId === undefined ||
    processGroupId === undefined ||
    residentKilobytes === undefined ||
    cpuTimeMilliseconds === undefined
  ) {
    return;
  }
  const residentBytes = residentKilobytes * 1024;
  if (!Number.isSafeInteger(residentBytes)) return;
  return {
    cpuTimeMilliseconds,
    processGroupId,
    processId,
    residentBytes,
  };
};

export const parsePsSnapshot = (output: string): readonly PsProcessRow[] => {
  if (
    Buffer.byteLength(output, "utf8") >
    processResourcePolicy.maximumPsOutputBytes
  ) {
    throw new PsSnapshotParseError("sampler_output_limit");
  }
  const lines = output.trim().length === 0 ? [] : output.trim().split("\n");
  if (lines.length > processResourcePolicy.maximumPsRows) {
    throw new PsSnapshotParseError("sampler_output_limit");
  }
  return lines.map((line) => {
    const row = parseRow(line);
    if (Predicate.isUndefined(row)) {
      throw new PsSnapshotParseError("sampler_output_invalid");
    }
    return row;
  });
};
