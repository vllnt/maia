import { execFile } from "node:child_process";
import {
  chmod,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import { Effect, Fiber, Logger } from "effect";
import { describe, expect, it } from "vitest";

import {
  renderMarkRestorePointScript,
  RUNTIME_FILE,
} from "../../host/index.js";
import { runLocal } from "../../testing/host.js";
import { holdDatabase } from "../../testing/lock-holder.js";
import { runStep } from "../step/index.js";

import { markRestorePoint } from "./point.js";
import { restoreBeforeRollback } from "./restore.js";
import {
  BACKUP_ONE,
  backupWith,
  databaseAt,
  expectUntouched,
  failure,
  home,
  type Install,
  live,
  markerOf,
  NONCE,
  restore,
  setup,
  stopCalls,
  takeMarker,
  useRestoreHome,
  valueAt,
} from "./testing/install-root.js";

useRestoreHome();

describe("restoring the database on an automatic rollback", () => {
  it("takes the newest restore point under a later lock when told to, and refuses it otherwise", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    backupWith(install, { name: BACKUP_ONE, value: "before" });
    databaseAt(live(install), "migrated", 81);
    const later = "fedcba9876543210fedcba9876543210";
    await writeFile(join(install.root, ".install-lock", "owner"), later);

    const refused = await runLocal(
      home,
      restoreBeforeRollback(install, later).pipe(Effect.flip),
    );
    expect(refused.message).toContain("restore point is missing");
    expect(valueAt(live(install))).toBe("migrated");

    const note = await runLocal(
      home,
      restoreBeforeRollback(install, later, true),
    );
    expect(note).toContain(`restored from ${BACKUP_ONE}`);
    expect(valueAt(live(install))).toBe("before");
  });

  it("fails closed, changing nothing, when the restore point is missing", async () => {
    const install = await setup();
    databaseAt(live(install), "migrated");
    backupWith(install, { name: BACKUP_ONE, value: "before" });

    const error = await failure(install);

    expect(error.message).toContain("restore point is missing");
    expect(error.remedy).toContain("Do not run");
    expect(error.remedy).not.toContain("unit is stopped");
    expect(error.remedy).toContain("may still be running");
    expect(valueAt(live(install))).toBe("migrated");
    expect(await stopCalls(install)).toBe(0);
  });

  it("fails closed when the restore point stops before its end line", async () => {
    const install = await setup();
    databaseAt(live(install), "before");
    await takeMarker(install);
    // A marker cut short lists no backups, so every old one would look new.
    const text = await readFile(markerOf(install), "utf8");
    const lines = text.split("\n");
    await writeFile(
      markerOf(install),
      lines.filter((line) => line !== "end").join("\n"),
    );
    databaseAt(live(install), "migrated", 81);
    backupWith(install, { name: BACKUP_ONE, value: "an old backup" });

    const error = await failure(install);

    expect(error.message).toContain("missing or incomplete");
    expect(error.remedy).toContain("Do not run");
    expect(error.remedy).not.toContain("unit is stopped");
    await expectUntouched(install, "migrated");
    expect(await stopCalls(install)).toBe(0);
  });

  it("leaves the rollback to run when the restore point saw no database either", async () => {
    const install = await setup();
    await rm(install.state, { force: true, recursive: true });
    await takeMarker(install);

    expect(await restore(install)).toBeUndefined();
    expect(await stopCalls(install)).toBe(1);
  });
});

describe("the restore point and the restore, when the host fails them", () => {
  const unreadable = [
    ["the profile's state directory", (install: Install) => install.state],
    [
      "the backup directory",
      (install: Install) => join(install.state, "migration-backups"),
    ],
  ] as const;

  it.skipIf(process.getuid?.() === 0).each(unreadable)(
    "takes no restore point when %s cannot be read, and names why",
    async (_name, locate) => {
      const install = await setup();
      databaseAt(live(install), "before");
      backupWith(install, { name: BACKUP_ONE, value: "ancient" });
      const hidden = locate(install);
      await chmod(hidden, 0o000);
      try {
        const error = await runLocal(
          home,
          runStep(
            "Mark restore point",
            renderMarkRestorePointScript({
              nonce: NONCE,
              root: install.root,
              runtime: `${install.runtimeDirectory}/bin/${RUNTIME_FILE}`,
              workingDirectory: install.service.workingDirectory,
            }),
          ).pipe(Effect.flip),
        );
        expect(error.detail ?? error.message).toContain(
          "migration backups could not be listed",
        );
      } finally {
        await chmod(hidden, 0o755);
      }

      const names = await readdir(install.service.workingDirectory);
      expect(
        names.filter((name) => name.startsWith(".restore-marker-")),
      ).toEqual([]);
      // Once the directory reads again, the ancient backup must not pass as this update's.
      databaseAt(live(install), "migrated", 81);
      const refused = await failure(install);
      expect(refused.message).toContain("restore point is missing");
      await expectUntouched(install, "migrated");
    },
  );
});

/** Puts a runtime in the install that runs the real one and logs each attempt: its exit status and how long it ran. */
const timedRuntime = async (
  install: Install,
  options: { readonly before?: string; readonly fifo?: string } = {},
) => {
  const log = join(install.root, "runtime.log");
  const timing = join(install.root, "timing.cjs");
  await writeFile(
    timing,
    `const started = Date.now(); process.on("exit", (code) => require("node:fs").appendFileSync(${JSON.stringify(log)}, "exit " + String(code) + " " + String(Date.now() - started) + "\\n"));`,
  );
  const runtime = join(install.runtimeDirectory, "bin", "node");
  await rm(runtime);
  const fifo = options.fifo ?? "";
  await writeFile(
    runtime,
    `#!/bin/sh\n'${process.execPath}' -r '${timing}' ${options.before ?? ""} "$@"\nstatus=$?\n[ "$status" != 3 ] || [ ! -p '${fifo}' ] || echo busy > '${fifo}'\nexit $status\n`,
  );
  await chmod(runtime, 0o755);
  return async () => {
    const text = await readFile(log, "utf8").catch(() => "");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [, status = "", ms = ""] = line.split(" ");
        return { ms: Number(ms), status: Number(status) };
      });
  };
};

/** A FIFO the runtime writes to when an attempt exits busy; the scope unblocks a pending read and closes it. */
const busySignal = (install: Install) =>
  Effect.gen(function* () {
    const fifo = join(install.root, "busy.fifo");
    yield* Effect.promise(async () => promisify(execFile)("mkfifo", [fifo]));
    // Opened for reading and writing, so neither end waits for the other.
    const handle = yield* Effect.acquireRelease(
      Effect.promise(async () => open(fifo, "r+")),
      (opened) =>
        Effect.promise(async () => {
          await opened.write("x").catch(() => 0);
          await opened.close();
        }),
    );
    return {
      fifo,
      next: Effect.promise(async () => handle.read(Buffer.alloc(16))).pipe(
        Effect.timeout("15 seconds"),
      ),
    };
  });

const WAIT = 300;
const WAITED = 250;

describe("the restore point, when the live database is locked", () => {
  it(
    "reads again after an attempt waited and failed busy, so a lock that clears does not cost the restore point",
    () =>
      runLocal(
        home,
        Effect.scoped(
          Effect.gen(function* () {
            const install = yield* Effect.promise(setup);
            databaseAt(live(install), "before", 83);
            const holder = yield* holdDatabase(live(install));
            const signal = yield* busySignal(install);
            const attempts = yield* Effect.promise(async () =>
              timedRuntime(install, { fifo: signal.fifo }),
            );
            const taken = yield* markRestorePoint(install, NONCE, {
              attempts: 20,
              pauseSeconds: 1,
              timeoutMs: WAIT,
            }).pipe(Effect.forkScoped);
            // An attempt has waited and failed busy before the lock goes.
            yield* signal.next;
            yield* holder.release;
            yield* Fiber.join(taken);

            const marker = yield* Effect.promise(async () =>
              readFile(markerOf(install), "utf8"),
            );
            expect(marker).toContain("version=83");
            const lines = yield* Effect.promise(attempts);
            expect(lines.at(-1)?.status).toBe(0);
            const failed = lines.filter((line) => line.status === 3);
            expect(failed.length).toBeGreaterThan(0);
            expect(failed.map((line) => line.ms >= WAITED)).not.toContain(
              false,
            );
          }),
        ),
      ),
    40_000,
  );

  it(
    "refuses with busy when SQLite's own timeout runs out, after waiting the bound on each attempt",
    () =>
      runLocal(
        home,
        Effect.scoped(
          Effect.gen(function* () {
            const install = yield* Effect.promise(setup);
            databaseAt(live(install), "before", 83);
            yield* holdDatabase(live(install));
            const attempts = yield* Effect.promise(async () =>
              timedRuntime(install),
            );

            const error = yield* markRestorePoint(install, NONCE, {
              attempts: 2,
              pauseSeconds: 0,
              timeoutMs: WAIT,
            }).pipe(Effect.flip);

            expect(error.code).toBe("busy");
            expect(error.remedy).toBeDefined();
            const lines = yield* Effect.promise(attempts);
            // Each attempt ran for the SQLite timeout, so it waited and did not fail at once.
            expect(lines.map((line) => line.status)).toEqual([3, 3]);
            expect(lines.map((line) => line.ms >= WAITED)).not.toContain(false);
            const names = yield* Effect.promise(async () =>
              readdir(install.service.workingDirectory),
            );
            expect(
              names.filter((name) => name.startsWith(".restore-marker-")),
            ).toEqual([]);
          }),
        ),
      ),
    40_000,
  );

  it.each([5, 261])(
    "treats result code %i of the BUSY family as busy",
    async (errcode) => {
      const install = await setup();
      databaseAt(live(install), "before", 83);
      const stub = join(install.root, "stub.cjs");
      await writeFile(
        stub,
        `const Module = require("node:module"); const load = Module._load; Module._load = function (request, ...rest) { if (request === "node:sqlite") { return { DatabaseSync: class { constructor() { throw Object.assign(new Error("stub"), { errcode: ${String(errcode)} }); } } }; } return load.call(this, request, ...rest); };`,
      );
      await timedRuntime(install, { before: `-r '${stub}'` });

      const error = await runLocal(
        home,
        markRestorePoint(install, NONCE, {
          attempts: 1,
          pauseSeconds: 0,
          timeoutMs: 50,
        }).pipe(Effect.flip),
      );

      expect(error.code).toBe("busy");
    },
  );

  it("keeps a marker without a version for a database that fails for another reason", async () => {
    const install = await setup();
    await writeFile(live(install), "this is not a database");

    await takeMarker(install);

    const marker = await readFile(markerOf(install), "utf8");
    expect(marker).toContain("databases=1");
    expect(marker).not.toContain("version=");
  });

  it.skipIf(process.getuid?.() === 0)(
    "logs the restore point as failed when the host could not take it, though the update goes on",
    async () => {
      const install = await setup();
      databaseAt(live(install), "before");
      const hidden = join(install.state, "migration-backups");
      await chmod(hidden, 0o000);
      const steps: string[] = [];
      const collect = Logger.make(({ message }) => {
        steps.push([message].flat().map(String).join(" "));
      });
      try {
        await runLocal(
          home,
          markRestorePoint(install, NONCE).pipe(
            Effect.provide(Logger.layer([collect])),
          ),
        );
      } finally {
        await chmod(hidden, 0o755);
      }
      expect(steps.map((step) => step.replace(/ ms=\d+$/u, ""))).toEqual([
        "step=restore-point state=start",
        "step=restore-point state=failed",
      ]);
    },
  );
});
