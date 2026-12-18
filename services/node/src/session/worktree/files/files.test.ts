import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { describe, expect } from "vitest";

import {
  INSIDE_FILE_MAXIMUM_DEPTH,
  type InsideReadStrategy,
  makeInsideFileReader,
  readRegularFile,
} from "./files.js";

const PAGE = "<p>page</p>";
const SECRET = "<p>secret</p>";
const READS = 400;
/** What a read raced by a swap may answer: nothing, or the page whole. */
const WHOLE = new Set(["none", PAGE]);

/** A page `names` names below the folder, in folders made for it. */
const pageAtDepth = async (work: string, names: number) => {
  const folder = Array.from({ length: names - 1 }, () => "d").join("/");
  await mkdir(join(work, folder), { recursive: true });
  await writeFile(join(work, folder, "index.html"), PAGE);
  return `${folder}/index.html`;
};

/**
 * A working directory an agent owns, with a FIFO and a folder beside it:
 * `work/reports/index.html` is the page, `outside/index.html` a file the
 * Session must not read.
 */
const folders = Effect.acquireRelease(
  Effect.promise(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "maia-files-")));
    const work = join(root, "work");
    await mkdir(join(work, "reports"), { recursive: true });
    await mkdir(join(root, "outside"));
    await writeFile(join(work, "reports", "index.html"), PAGE);
    await writeFile(join(root, "outside", "index.html"), SECRET);
    await promisify(execFile)("mkfifo", [join(root, "pipe")]);
    return { root, work };
  }),
  ({ root }) =>
    Effect.promise(() => rm(root, { force: true, recursive: true })),
);

/** Gives `first` the name of `second` and `second` the name of `first`, through a spare name. */
const exchange = async (first: string, second: string) => {
  await rename(first, `${first}.moving`);
  await rename(second, first);
  await rename(`${first}.moving`, second);
};

/** Exchanges two names over and over until the scope closes, as an agent racing a read would. */
const exchanging = (first: string, second: string) =>
  Effect.forkScoped(
    Effect.forever(Effect.promise(() => exchange(first, second))),
  );

const textOf = (file: Option.Option<{ readonly bytes: Uint8Array }>) =>
  Option.match(file, {
    onNone: () => "none",
    onSome: ({ bytes }) => Buffer.from(bytes).toString("utf8"),
  });

type Reader = ReturnType<typeof makeInsideFileReader>;

/** What `READS` reads of the page answered, one after another, each answer once. */
const answersOf = (read: Reader, work: string) =>
  Effect.forEach(Array.from({ length: READS }), () =>
    read(work, "reports/index.html", 1024).pipe(Effect.map(textOf)),
  ).pipe(Effect.map((answers) => [...new Set(answers)].toSorted()));

const onLinux = process.platform === "linux";

/** The strategies this host can run: Linux alone names a child of an open folder. */
const STRATEGIES: readonly InsideReadStrategy[] = onLinux
  ? ["open-folders", "two-walks"]
  : ["two-walks"];

describe("a regular file read without following a link", () => {
  it.live("refuses a FIFO at once, without waiting for its writer", () =>
    Effect.gen(function* () {
      const { root } = yield* folders;
      const refused = yield* Effect.flip(
        readRegularFile(join(root, "pipe"), 1024),
      );
      expect(refused.code).toBe("path_invalid");
    }),
  );

  it.live("refuses a link as a symbolic link", () =>
    Effect.gen(function* () {
      const { root } = yield* folders;
      const link = join(root, "a-link");
      yield* Effect.promise(() => symlink(join(root, "pipe"), link));
      const refused = yield* Effect.flip(readRegularFile(link, 1024));
      expect(refused.message).toBe("The file is a symbolic link.");
    }),
  );

  it.live.skipIf(!onLinux)(
    "refuses a file that holds more than its checked size",
    () =>
      Effect.gen(function* () {
        const refused = yield* Effect.flip(
          readRegularFile("/proc/self/status", 64 * 1024),
        );
        expect(refused.message).toBe("The file grew while it was read.");
      }),
  );
});

describe.each(STRATEGIES)("a file read inside a folder by %s", (strategy) => {
  const read = makeInsideFileReader(strategy);

  it.live("reads a page at the deepest path, and none one name deeper", () =>
    Effect.gen(function* () {
      const { work } = yield* folders;
      const [deepest, deeper] = yield* Effect.promise(async () => [
        await pageAtDepth(join(work, "a"), INSIDE_FILE_MAXIMUM_DEPTH - 1),
        await pageAtDepth(join(work, "b"), INSIDE_FILE_MAXIMUM_DEPTH),
      ]);
      const answers = yield* Effect.forEach(
        [`a/${String(deepest)}`, `b/${String(deeper)}`],
        (path) => read(work, path, 1024).pipe(Effect.map(textOf)),
      );
      expect(answers).toEqual([PAGE, "none"]);
    }),
  );

  it.live("reads the page by a relative and by an absolute path", () =>
    Effect.gen(function* () {
      const { work } = yield* folders;
      const page = { bytes: Buffer.from(PAGE), path: "reports/index.html" };
      const relative = yield* read(work, "reports/index.html", 1024);
      const absolute = yield* read(
        work,
        join(work, "reports", "index.html"),
        1024,
      );
      expect(Option.map(relative, ({ path }) => path)).toEqual(
        Option.some(page.path),
      );
      expect([textOf(relative), textOf(absolute)]).toEqual([PAGE, PAGE]);
    }),
  );

  it.live(
    "answers none for a file outside the folder, behind a link, over the bound or missing",
    () =>
      Effect.gen(function* () {
        const { root, work } = yield* folders;
        yield* Effect.promise(async () => {
          await symlink(join(root, "outside"), join(work, "linked"));
          await symlink(
            join(root, "outside", "index.html"),
            join(work, "reports", "linked.html"),
          );
        });
        const answers = yield* Effect.forEach(
          [
            ["../outside/index.html", 1024],
            ["linked/index.html", 1024],
            ["reports/linked.html", 1024],
            ["reports/index.html", PAGE.length - 1],
            ["reports/missing.html", 1024],
            [".", 1024],
          ] as const,
          ([path, bound]) => read(work, path, bound).pipe(Effect.map(textOf)),
        );
        expect(answers).toEqual(answers.map(() => "none"));
      }),
  );

  it.live(
    "answers none or the page, and never waits, while the page is swapped for a FIFO",
    () =>
      Effect.gen(function* () {
        const { root, work } = yield* folders;
        yield* exchanging(
          join(work, "reports", "index.html"),
          join(root, "pipe"),
        );
        const answers = yield* answersOf(read, work);
        expect(answers.filter((answer) => !WHOLE.has(answer))).toEqual([]);
      }),
  );
});

describe("a file read inside a folder through open folders", () => {
  it.live.skipIf(!onLinux)(
    "never answers a file outside the folder while its folder is swapped for a link and back",
    () =>
      Effect.gen(function* () {
        const { root, work } = yield* folders;
        yield* Effect.promise(() =>
          symlink(join(root, "outside"), join(root, "link")),
        );
        yield* exchanging(join(work, "reports"), join(root, "link"));
        const answers = yield* answersOf(
          makeInsideFileReader("open-folders"),
          work,
        );
        expect(answers).not.toContain(SECRET);
        expect(answers.filter((answer) => !WHOLE.has(answer))).toEqual([]);
      }),
  );
});
