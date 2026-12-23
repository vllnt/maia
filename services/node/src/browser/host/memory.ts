import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { Effect, FileSystem, Layer, Option, Stream } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

/**
 * The summed resident memory of the browser's processes in bytes, or none
 * when the Node cannot measure a process. Shared pages count once per
 * process, so the sum overstates and the cap errs toward closing sooner. A
 * missing measurement is never zero: the Node treats it as over the cap.
 */
export type BrowserMemory = (
  processIds: readonly number[],
) => Effect.Effect<Option.Option<number>>;

const KIBIBYTE = 1024;

const linuxResident =
  (fileSystem: FileSystem.FileSystem) => (processId: number) =>
    fileSystem.readFileString(`/proc/${String(processId)}/status`).pipe(
      Effect.map((status) => {
        const kibibytes = /^VmRSS:\s+(\d+) kB$/mu.exec(status)?.[1];
        return kibibytes === undefined
          ? Option.none<number>()
          : Option.some(Number(kibibytes) * KIBIBYTE);
      }),
      Effect.orElseSucceed(() => Option.none<number>()),
    );

const sum = (values: readonly Option.Option<number>[]): Option.Option<number> =>
  values.reduce(
    (total, value) =>
      Option.flatMap(total, (bytes) =>
        Option.map(value, (more) => bytes + more),
      ),
    Option.some(0),
  );

/** Linux reads each process's `VmRSS` from `/proc`. */
export const linuxBrowserMemory =
  (fileSystem: FileSystem.FileSystem): BrowserMemory =>
  (processIds) =>
    processIds.length === 0
      ? Effect.succeed(Option.none())
      : Effect.map(
          Effect.forEach(processIds, linuxResident(fileSystem), {
            concurrency: 4,
          }),
          sum,
        );

/** The summed `ps` rows in bytes, or none unless every process has one. */
const psTotal = (
  output: string,
  processIds: readonly number[],
): Option.Option<number> => {
  const rows = output
    .trim()
    .split(/\s+/u)
    .filter((row) => row !== "");
  return rows.length === processIds.length &&
    rows.every((row) => /^\d+$/u.test(row))
    ? Option.some(
        rows.reduce((total, row) => total + Number(row) * KIBIBYTE, 0),
      )
    : Option.none<number>();
};

/** macOS asks `/bin/ps` for every process's resident size at once, through the Node's spawner. */
export const darwinBrowserMemory =
  (spawner: ChildProcessSpawner["Service"]): BrowserMemory =>
  (processIds) =>
    processIds.length === 0
      ? Effect.succeed(Option.none())
      : spawner
          .spawn(
            ChildProcess.make(
              "/bin/ps",
              ["-o", "rss=", "-p", processIds.join(",")],
              { env: {}, extendEnv: false, stderr: "ignore", stdin: "ignore" },
            ),
          )
          .pipe(
            Effect.flatMap((handle) =>
              handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            ),
            Effect.scoped,
            Effect.map((output) => psTotal(output, processIds)),
            Effect.orElseSucceed(() => Option.none<number>()),
          );

/** The platform's sampler; another platform measures nothing, so its browser never opens. */
export const systemBrowserMemory: Effect.Effect<BrowserMemory> = Effect.gen(
  function* () {
    if (process.platform === "linux")
      return linuxBrowserMemory(yield* FileSystem.FileSystem);
    if (process.platform !== "darwin")
      return (): Effect.Effect<Option.Option<number>> =>
        Effect.succeed(Option.none());
    return darwinBrowserMemory(yield* ChildProcessSpawner);
  },
).pipe(
  Effect.provide(
    Layer.provideMerge(
      NodeChildProcessSpawner.layer,
      Layer.merge(NodeFileSystem.layer, NodePath.layer),
    ),
  ),
);
