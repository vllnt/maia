import { Data, Effect } from "effect";

import { execFilePromise } from "./darwin-native-host.js";

/**
 * A failed inspection names its step and nothing else. The tool's output can
 * hold another process's arguments or environment, so it never rides on the
 * error.
 */
export class InspectionFailure extends Data.TaggedError("InspectionFailure")<{
  readonly step: string;
}> {}

/** Runs `ps` with these arguments and returns its output. */
export type Ps = (
  arguments_: readonly string[],
) => Effect.Effect<string, InspectionFailure>;

/** A busy host lists thousands of processes; the listing stays compact, and this bound has room to spare. */
const LISTING_BUFFER_BYTES = 16 * 1024 * 1024;

export const makePs =
  (maxBuffer = LISTING_BUFFER_BYTES): Ps =>
  (arguments_) =>
    Effect.tryPromise({
      catch: () => new InspectionFailure({ step: "ps" }),
      try: () => execFilePromise("/bin/ps", arguments_, { maxBuffer }),
    }).pipe(Effect.map(({ stdout }) => stdout));

type Row = {
  readonly command: string;
  readonly parent: string;
  readonly pid: string;
};

const MAXIMUM_ANCESTRY = 8;

const normalize = (text: string): string =>
  text.trim().replaceAll(/\s+/gu, " ");

/**
 * The processes running `executable` that descend from `ownerPid`, read from
 * a compact listing of pid, parent pid and executable path. A process that
 * another test run or the host started has another ancestry and stays out.
 */
const ownedProcesses = (
  listing: string,
  executable: string,
  ownerPid: number,
): Row[] => {
  const rows = listing.split("\n").flatMap((line) => {
    const [, pid, parent, command] =
      /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line) ?? [];
    return pid && parent && command
      ? [{ command: normalize(command), parent, pid }]
      : [];
  });
  const parents = new Map(rows.map((row) => [row.pid, row.parent]));
  const descends = (pid: string, depth: number): boolean => {
    const parent = parents.get(pid);
    return (
      parent !== undefined &&
      (parent === String(ownerPid) ||
        (depth < MAXIMUM_ANCESTRY && descends(parent, depth + 1)))
    );
  };
  return rows.filter(
    (row) => row.command === executable && descends(row.pid, 0),
  );
};

/**
 * The host can hand a pid to another process between the listing and a later
 * query. The environment query runs while the pid shows the parent and
 * executable the listing gave it, and the entry stands if the pid shows them
 * afterwards too, so another process's environment never leaves this function.
 */
const entryOf = (ps: Ps, row: Row) =>
  Effect.gen(function* () {
    const expected = normalize(`${row.parent} ${row.command}`);
    const identity = () =>
      ps(["-p", row.pid, "-o", "ppid=,comm="]).pipe(Effect.map(normalize));
    if ((yield* identity()) !== expected) return [];
    const entry = yield* ps(["-E", "-ww", "-p", row.pid, "-o", "command="]);
    return (yield* identity()) === expected ? [entry.trim()] : [];
  });

/**
 * The process-list entry, with its environment, of each process running
 * `executable` under `ownerPid`.
 */
export const ownedEntries = (input: {
  readonly executable: string;
  readonly ownerPid: number;
  readonly ps: Ps;
}) =>
  Effect.gen(function* () {
    const listing = yield* input.ps(["-axo", "pid=,ppid=,comm="]);
    const entries = yield* Effect.forEach(
      ownedProcesses(listing, input.executable, input.ownerPid),
      (row) => entryOf(input.ps, row),
    );
    return entries.flat();
  });
