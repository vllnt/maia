import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  applyMigrations,
  configureDatabase,
  LATEST_SCHEMA_VERSION,
} from "../../../../../storage/schema/index.js";
import {
  directChildPids,
  execFilePromise,
  fileExists,
  fixture,
  launchBody,
  pidExists,
  request,
  supportsDarwinHost,
} from "../../../../../testing/darwin-native-host.js";
import { readPids, waitFor } from "../../../../../testing/fixture-wait.js";
import type {
  ProcessResourceManagerService,
  RegisteredProcessResourceLaunchRequest,
} from "../../contract/index.js";
import { withCodexIntegrationAuthorization } from "../../index.js";
import {
  applyCodexIntegrationAuthorization,
  createCodexIntegrationPlan,
  dispatchCodexIntegrationPermit,
  issueCodexIntegrationPermit,
  showCodexIntegrationAuthorization,
  startCodexIntegrationPermit,
} from "../../integration-authorization/index.js";
import {
  encodeProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";

const describeDarwin = supportsDarwinHost ? describe : describe.skip;

/**
 * A stand-in Node: a shell that starts the host the way the bootstrap does
 * (its artifact on descriptor 3, the vouched target on 4, control on stdin);
 * the test SIGKILLs it. The test process holds the control pipe's write end,
 * so the host never sees it close: the Node's death alone can end the tree.
 */
const standInNodeScript = `"$1" <"$2" >/dev/null 3<"$1" 4<"$3" & echo $! >"$4"; wait`;

/** A launcher that exits before the host runs: launchd adopts the host. */
const goneLauncherScript = `( "$1" <"$2" >/dev/null 3<"$1" 4<"$3" & echo $! >"$4" ); exit 0`;

const readHostPid = async (path: string): Promise<number | undefined> => {
  const text = (await fileExists(path)) ? await readFile(path, "utf8") : "";
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
};

const startUnderStandInNode = async (
  name: string,
  launchRequest: RegisteredProcessResourceLaunchRequest,
  script = standInNodeScript,
) => {
  const fifo = join(fixture.root, `${name}.fifo`);
  const hostPidFile = join(fixture.root, `${name}.host.pid`);
  await execFilePromise("/usr/bin/mkfifo", ["-m", "600", fifo]);
  const node = spawn(
    "/bin/sh",
    [
      "-c",
      script,
      "sh",
      fixture.hostPath,
      fifo,
      launchRequest.executable,
      hostPidFile,
    ],
    { stdio: "ignore" },
  );
  const exited = once(node, "exit");
  exited.catch((error: unknown) => error);
  // The host blocks opening its control pipe, so it runs after this open.
  if (script === goneLauncherScript) await exited;
  const control = await open(fifo, "w");
  const nonce = randomBytes(32);
  await control.write(
    Buffer.concat([
      encodeProcessHostMessage(nonce, {
        body: launchBody(launchRequest),
        type: processHostMessageType.launch,
      }),
      encodeProcessHostMessage(nonce, { type: processHostMessageType.start }),
    ]),
  );
  await Effect.runPromise(
    waitFor(async () => (await readHostPid(hostPidFile)) !== undefined),
  );
  const hostPid = await readHostPid(hostPidFile);
  if (hostPid === undefined) throw new Error("The host did not start.");
  const killNode = async () => {
    node.kill("SIGKILL");
    await exited;
  };
  return { control, hostPid, killNode };
};

const killSurvivors = (pids: readonly number[]): void => {
  pids.filter(pidExists).forEach((pid) => process.kill(pid, "SIGKILL"));
};

const policy = {
  adapterVersion: "codex-0.147.0",
  sandboxPolicyRevision: "sandbox-v1",
  vouchPolicyRevision: "vouch-v1",
};

/** A crashed Node's database: one started Codex permit on this host's tree. */
const at = (millis: number): string =>
  new Date(Date.now() + millis).toISOString();

const seedStartedPermit = (databasePath: string, hostPid: number): void => {
  const database = new DatabaseSync(databasePath);
  configureDatabase(database);
  applyMigrations(database, LATEST_SCHEMA_VERSION, at(0));
  createCodexIntegrationPlan(database, {
    commandId: "command_plan",
    planId: "plan_crash",
    recordedAt: at(1),
    requestDigest: "digest_plan",
    target: {
      ...policy,
      executableIdentity: { device: "1", inode: "2", sizeBytes: "3" },
      executablePath: "/opt/maia/bin/codex",
      executableSha256: "a".repeat(64),
      ownerKinds: ["codex-probe"],
    },
  });
  applyCodexIntegrationAuthorization(database, {
    commandId: "command_apply",
    planId: "plan_crash",
    policy,
    recordedAt: at(2),
    requestDigest: "digest_apply",
  });
  const { permit } = issueCodexIntegrationPermit(database, {
    commandId: "command_issue",
    fenceId: "fence_crash",
    ownerKind: "codex-probe",
    policy,
    recordedAt: at(3),
    requestDigest: "digest_issue",
    scopeCommandId: "scope_crash",
  });
  const transition = {
    permitId: permit.id,
    policy,
    revision: "1",
  };
  dispatchCodexIntegrationPermit(database, {
    ...transition,
    commandId: "command_dispatch",
    recordedAt: at(4),
    requestDigest: "digest_dispatch",
  });
  startCodexIntegrationPermit(database, {
    ...transition,
    commandId: "command_start",
    containmentJson: JSON.stringify({
      kind: "darwin_process_group",
      processGroupId: hostPid,
    }),
    processTreeId: "process_crash",
    recordedAt: at(5),
    requestDigest: "digest_start",
  });
  database.close();
};

const unusedManager: ProcessResourceManagerService = {
  activeCount: Effect.succeed(0),
  health: Effect.die("The recovery test launches nothing."),
  refresh: Effect.void,
  spawn: () => Effect.die("The recovery test launches nothing."),
};

/** Starts a Node over that database, as after a restart, with the real check. */
const recoverAfterCrash = async (name: string, hostPid: number) => {
  const databasePath = join(fixture.root, `${name}.sqlite`);
  seedStartedPermit(databasePath, hostPid);
  await Effect.runPromise(
    Effect.scoped(
      withCodexIntegrationAuthorization({
        databasePath,
        enabled: true,
        manager: unusedManager,
      }),
    ),
  );
  const database = new DatabaseSync(databasePath);
  const permit = database
    .prepare(
      "SELECT terminal_reason AS reason FROM integration_authorization_permits",
    )
    .get()?.reason;
  const authorization =
    showCodexIntegrationAuthorization(database)?.authorization.state;
  database.close();
  return { authorization, permit };
};

describeDarwin("darwin-arm64 host after its Node dies", () => {
  it("ends a cooperative tree, and a descendant that left its group, when its Node dies while another process holds the control pipe", async () => {
    const escapedPidFile = join(fixture.root, "orphaned-escaped.pid");
    const started = await startUnderStandInNode(
      "orphaned-cooperative",
      request(["escape-stubborn", escapedPidFile], {
        selectedTier: "cooperative_multi_pgid",
      }),
    );
    const pids: number[] = [started.hostPid];
    try {
      await Effect.runPromise(waitFor(() => fileExists(escapedPidFile)));
      pids.push(
        ...(await directChildPids(started.hostPid)),
        ...(await Effect.runPromise(readPids(escapedPidFile))),
      );
      expect(pids).toHaveLength(3);

      await started.killNode();
      // Within the 5-second grace a restarted Node waits on a macOS tree.
      await Effect.runPromise(
        waitFor(() => pids.every((pid) => !pidExists(pid))),
      );
      await expect(
        recoverAfterCrash("orphaned-cooperative", started.hostPid),
      ).resolves.toEqual({ authorization: "active", permit: "failed" });
    } finally {
      await started.control.close();
      killSurvivors(pids);
    }
  }, 15_000);

  it("keeps the host and its group alive after its Node dies while it cannot show the tree ended", async () => {
    const escapedPidFile = join(fixture.root, "orphaned-unproven.pid");
    const started = await startUnderStandInNode(
      "orphaned-unproven",
      request(["escape", escapedPidFile]),
    );
    const pids: number[] = [started.hostPid];
    try {
      pids.push(...(await Effect.runPromise(readPids(escapedPidFile))));
      await started.killNode();
      // Recovery waits out the 5-second grace, past the host's 3-second
      // cleanup deadline after which a host whose Node lives gives up.
      await expect(
        recoverAfterCrash("orphaned-unproven", started.hostPid),
      ).resolves.toEqual({
        authorization: "cleanup_unknown",
        permit: "cleanup_unknown",
      });
      expect(pids.every((pid) => pidExists(pid))).toBe(true);
      // Once the escaped process ends, the group lists the host alone and
      // no tracked member lives, so the host sees the tree ended and exits.
      process.kill(pids[1] ?? 0, "SIGKILL");
      await Effect.runPromise(waitFor(() => !pidExists(started.hostPid)));
    } finally {
      await started.control.close();
      killSurvivors(pids);
      await Effect.runPromise(
        waitFor(() => pids.every((pid) => !pidExists(pid))),
      );
    }
  }, 15_000);

  it("launches nothing when its launcher died before it ran", async () => {
    const marker = join(fixture.root, "gone-launcher.marker");
    const started = await startUnderStandInNode(
      "gone-launcher",
      request(["marker", marker]),
      goneLauncherScript,
    );
    try {
      await Effect.runPromise(waitFor(() => !pidExists(started.hostPid)));
      expect(await fileExists(marker)).toBe(false);
    } finally {
      await started.control.close();
      killSurvivors([started.hostPid]);
    }
  });
});

// Each check drives one internal of the C host with no real target and exits 0.
describeDarwin("darwin-arm64 host internals", () => {
  it("closes output after a partial STARTED frame without corrupting queue accounting", async () => {
    const result = await execFilePromise(fixture.outboundQueueFixturePath, []);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });

  it.each([
    {
      check: "cleanup-deadline",
      title:
        "ends the stream with a failed frame when cleanup passes its deadline without a terminal frame",
    },
    {
      check: "terminal-output-held-slave",
      title:
        "reports every byte a terminal holds when a process still holds its slave open",
    },
    {
      check: "terminal-unread-input",
      title:
        "reports no failure for terminal input the target never read when it wrote no output",
    },
    {
      check: "terminal-closed-slave",
      title:
        "reports no failure for a terminal whose slave closed with nothing pending",
    },
    {
      check: "drain-read-interrupted-7",
      title:
        "reads all output and reports the exit when signals interrupt a read seven times",
    },
    {
      check: "drain-read-interrupted-8",
      title:
        "reports an incomplete output failure and no exit when signals interrupt a read eight times",
    },
    {
      check: "drain-write-interrupted-8",
      title:
        "delivers all output when signals interrupt one flush eight times and the retry succeeds",
    },
    {
      check: "drain-write-interrupted-16",
      title:
        "reports a saturated output failure and no exit when signals interrupt both flushes eight times",
    },
    {
      check: "flush-interrupted",
      title:
        "gives up a flush after eight interruptions and keeps the frame queued for the next one",
    },
    {
      check: "stdin-hold",
      title:
        "holds a stdin chunk the pending input has no room for, then takes it whole once the target read",
    },
  ])("$title", async ({ check }) => {
    const result = await execFilePromise(fixture.hostTestFixturePath, [check]);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
  });
});
