export type LinuxProcessIdentity = {
  readonly processGroupId: number;
  readonly processId: number;
  readonly startTimeTicks: bigint;
};

const parsePositiveInteger = (value: string): number | undefined => {
  if (!/^[0-9]+$/u.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const parseStartTimeTicks = (value: string): bigint | undefined => {
  if (!/^[0-9]+$/u.test(value)) return;
  const parsed = BigInt(value);
  return parsed >= 0n ? parsed : undefined;
};

/** Parses the PID, owner process group, and kernel start tick from /proc/PID/stat. */
export const parseLinuxProcessIdentity = (
  output: string,
): LinuxProcessIdentity | undefined => {
  const commandStart = output.indexOf("(");
  const commandEnd = output.lastIndexOf(")");
  if (commandStart < 1 || commandEnd <= commandStart) return;
  const processId = parsePositiveInteger(output.slice(0, commandStart).trim());
  const fields = output
    .slice(commandEnd + 1)
    .trim()
    .split(/\s+/u);
  const processGroupId = parsePositiveInteger(fields[2] ?? "");
  const startTimeTicks = parseStartTimeTicks(fields[19] ?? "");
  if (
    processId === undefined ||
    processGroupId === undefined ||
    startTimeTicks === undefined
  ) {
    return;
  }
  return { processGroupId, processId, startTimeTicks };
};

export const isSameLinuxProcessIdentity = (
  left: LinuxProcessIdentity,
  right: LinuxProcessIdentity,
): boolean =>
  left.processId === right.processId &&
  left.processGroupId === right.processGroupId &&
  left.startTimeTicks === right.startTimeTicks;

export const isStableOwnedLinuxProcess = (
  expected: { readonly processGroupId: number; readonly processId: number },
  before: LinuxProcessIdentity,
  after: LinuxProcessIdentity,
): boolean =>
  before.processId === expected.processId &&
  before.processGroupId === expected.processGroupId &&
  after.processGroupId === expected.processGroupId &&
  isSameLinuxProcessIdentity(before, after);
