import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  localNodeRequestChannel,
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
  monitorBootstrapCreateResultSchema,
  nodeApiInvocationAuthenticationSchema,
} from "./contract.js";
import {
  RECEIPT_LIST_FILTER_METHODS,
  RECEIPT_LIST_NON_FILTER_METHODS,
} from "./index.js";
import { LOCAL_NODE_REQUEST_METHODS } from "./node-api/index.js";
import {
  localNodeOperationErrorCodeSchema,
  localNodeStatusResultSchema,
} from "./status.js";

const unavailableObservations = {
  cpuTimeMilliseconds: {
    availableTrees: 0,
    budget: "declared_per_tree_limit",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  fileDescriptorCount: {
    availableTrees: 0,
    budget: "unavailable_not_declared",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  ioReadBytes: {
    availableTrees: 0,
    budget: "unavailable_not_declared",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  ioWriteBytes: {
    availableTrees: 0,
    budget: "unavailable_not_declared",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  observedPeakRssBytes: {
    availableTrees: 0,
    budget: "declared_per_tree_limit",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  processCount: {
    availableTrees: 0,
    budget: "declared_per_tree_limit",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  rssBytes: {
    availableTrees: 0,
    budget: "declared_per_tree_limit",
    state: "unavailable",
    unavailableTrees: 0,
    warningTrees: 0,
  },
  treeCount: 0,
} as const;

const processResources = {
  activeTrees: 0,
  admission: {
    availableTrees: 128,
    capacity: 128,
    queuedSpawns: 0,
    state: "available",
    usedTrees: 0,
  },
  capability: {
    hardLimitEnforcement: "unavailable",
    metricSampling: "host_sampled",
    mode: "macos_cooperative",
    observedPressureTermination: "disabled",
    releaseQualified: false,
    sourceCandidate: true,
  },
  cleanupUnknownTrees: 0,
  fencedTrees: 0,
  nextStep: "none",
  observations: unavailableObservations,
  pressure: "healthy",
  supervision: { trackedTrees: 0, watcherFibers: 0 },
} as const;

const status = {
  instanceId: "instance_resource_status",
  lifecycle: "ready",
  method: "node.status",
  pid: 123,
  processResources,
  profile: "default",
  startedAt: "2026-08-12T00:00:00.000Z",
  storage: {
    integrity: "ok",
    journalMode: "wal",
    schemaTag: "maia.node-storage/v9",
    schemaVersion: 9,
  },
} as const;

const retentionAccepted = (value: Record<string, unknown>) =>
  localNodeStatusResultSchema.safeParse({
    ...status,
    storage: { ...status.storage, events: value },
  }).success;

const named = (hostName: string) =>
  localNodeStatusResultSchema.safeParse({ ...status, hostName }).success;

const statusRequest = (parameters: unknown) =>
  localNodeRequestPayloadSchema.safeParse({
    method: "node.status",
    parameters,
  });

describe("node.status host health", () => {
  const hostHealth = {
    cpuCores: 8,
    diskFreeGib: 0,
    diskFreePercent: 0,
    diskTotalGib: 240,
    observedAt: "2026-08-01T12:00:00Z",
    pressure: { level: "overloaded", resources: ["disk"] },
  };
  const contributor = {
    containment: "none",
    cpuPercent: 180.5,
    projectId: "project-1",
    rssBytes: 2_147_483_648,
    sampleWindowMs: 5000,
    sessionId: "s-1",
    title: "Build the index",
  };

  it("exposes detailed measurements only when explicitly requested", () => {
    expect(statusRequest({}).success).toBe(true);
    expect(statusRequest({ hostHealth: true }).success).toBe(true);
    expect(statusRequest({ hostHealth: "pressure" }).success).toBe(true);
    expect(statusRequest({ hostHealth: false }).success).toBe(false);
    expect(statusRequest({ hostHealth: "true" }).success).toBe(false);
  });

  it("preserves partial measurements and accepts older replies", () => {
    expect(
      localNodeStatusResultSchema.parse({ ...status, hostHealth }).hostHealth,
    ).toEqual(hostHealth);
    expect(
      localNodeStatusResultSchema.parse(status).hostHealth,
    ).toBeUndefined();
  });

  it("accepts a warning with absolute host readings", () => {
    const warning = {
      ...hostHealth,
      cpuUsedPercent: 37.5,
      diskFreeGib: 4.6,
      diskPressure: "warn",
      pressure: { level: "warn", resources: ["disk"] },
    };
    expect(
      localNodeStatusResultSchema.parse({ ...status, hostHealth: warning })
        .hostHealth,
    ).toEqual(warning);
  });

  it("names the measured Sessions behind CPU or memory pressure", () => {
    const pressured = {
      ...hostHealth,
      contributors: [contributor, { projectId: "project-1", sessionId: "s-2" }],
      pressure: { level: "overloaded", resources: ["cpu", "memory"] },
    };
    expect(
      localNodeStatusResultSchema.parse({ ...status, hostHealth: pressured })
        .hostHealth,
    ).toEqual(pressured);
  });

  it.each([
    { cpuCores: 0 },
    { cpuUsedPercent: -0.01 },
    { cpuUsedPercent: 100.01 },
    { memoryAvailableGib: Number.POSITIVE_INFINITY },
    { diskFreePercent: 101 },
    { pressure: { level: "ok", resources: ["cpu"] } },
    { pressure: { level: "busy", resources: [] } },
    { pressure: { level: "warn", resources: [] } },
    { pressure: { level: "overloaded", resources: ["network"] } },
    { contributors: [] },
    { contributors: Array.from({ length: 6 }, () => contributor) },
    { contributors: [{ ...contributor, cpuPercent: -1 }] },
    { contributors: [{ ...contributor, sampleWindowMs: 60_000 }] },
    { contributors: [{ ...contributor, cwd: "/tmp" }] },
  ])("rejects invalid readings or pressure %j", (invalid) => {
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        hostHealth: { ...hostHealth, ...invalid },
      }).success,
    ).toBe(false);
  });
});

describe("the Node's host name in its status", () => {
  it("carries the host's name, and a status without one still reads", () => {
    expect(
      localNodeStatusResultSchema.parse({ ...status, hostName: "build-box" })
        .hostName,
    ).toBe("build-box");
    expect(localNodeStatusResultSchema.parse(status).hostName).toBeUndefined();
  });

  it("refuses an empty name, a control character and one longer than a DNS name", () => {
    expect(named("")).toBe(false);
    expect(named("box\nother")).toBe(false);
    expect(named("a".repeat(254))).toBe(false);
    expect(named("a".repeat(253))).toBe(true);
  });
});

describe("local-node event retention status", () => {
  const events = { checkpointBlocked: true, excessBytes: 12, oldestAgeMs: 3 };
  const withEvents = { ...status, storage: { ...status.storage, events } };

  it("accepts a status with and without retention, so a newer client reads an older Node", () => {
    expect(localNodeStatusResultSchema.parse(withEvents)).toEqual(withEvents);
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
    expect(
      localNodeStatusResultSchema.parse({
        ...status,
        storage: { ...status.storage, events: { excessBytes: 0 } },
      }).storage.events,
    ).toEqual({ excessBytes: 0 });
  });

  it("rejects retention values that are negative, fractional or unknown", () => {
    expect(retentionAccepted({ excessBytes: -1 })).toBe(false);
    expect(retentionAccepted({ excessBytes: 1.5 })).toBe(false);
    expect(retentionAccepted({ excessBytes: 0, oldestAgeMs: -1 })).toBe(false);
    expect(retentionAccepted({ excessBytes: 0, extra: true })).toBe(false);
    expect(retentionAccepted({})).toBe(false);
  });

  it("is rejected by the storage block the last release read, so clients and Node upgrade together", () => {
    // Copied from @maiaos/protocol 0.1.0-canary.28, dist/local-node/effect-schema.js, the `storage`
    // field of `localNodeStatusResultEffectSchema` (npm pack @maiaos/protocol@0.1.0-canary.28). It
    // predates `events`, so a canary.28 client reads the block with excess properties rejected.
    const canary28Storage = Schema.Struct({
      integrity: Schema.Literals(["ok", "unavailable"]),
      journalMode: Schema.Literal("wal"),
      schemaTag: Schema.String.check(
        Schema.isBetweenLength(20, 64),
        Schema.isPattern(/^maia\.node-storage\/v[1-9]\d*$/u),
      ),
      schemaVersion: Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThanOrEqualTo(65_535),
      ),
    });
    const previous = Schema.decodeUnknownResult(canary28Storage, {
      onExcessProperty: "error",
    });
    // A Node that reports retention is a documented alpha break for that client.
    expect(Result.isSuccess(previous(status.storage))).toBe(true);
    expect(Result.isFailure(previous(withEvents.storage))).toBe(true);
    // The current schema reads both, so a new client reads an old Node.
    expect(localNodeStatusResultSchema.safeParse(status).success).toBe(true);
    expect(localNodeStatusResultSchema.safeParse(withEvents).success).toBe(
      true,
    );
  });
});

describe("local-node process-resource status", () => {
  it("accepts a bounded cooperative projection and rejects inconsistent counts", () => {
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
    const retired = {
      ...status,
      storage: { ...status.storage, integrity: "unavailable" },
    };
    expect(localNodeStatusResultSchema.parse(retired)).toEqual(retired);
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        storage: { ...status.storage, integrity: "corrupt" },
      }).success,
    ).toBe(false);
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: {
          ...processResources,
          admission: {
            ...processResources.admission,
            usedTrees: 1,
          },
        },
      }).success,
    ).toBe(false);
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: {
          ...processResources,
          observations: {
            ...unavailableObservations,
            treeCount: 1,
          },
        },
      }).success,
    ).toBe(false);
  });

  it("accepts bounded partial observations and inspect-only pressure warnings", () => {
    const unavailableTreeMetric = {
      availableTrees: 0,
      budget: "unavailable_not_declared",
      state: "unavailable",
      unavailableTrees: 1,
      warningTrees: 0,
    } as const;
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: {
          ...processResources,
          activeTrees: 1,
          admission: {
            ...processResources.admission,
            availableTrees: 127,
            usedTrees: 1,
          },
          nextStep: "inspect_observed_pressure",
          observations: {
            cpuTimeMilliseconds: {
              availableTrees: 1,
              budget: "declared_per_tree_limit",
              maximumValue: 60_000,
              state: "available",
              unavailableTrees: 0,
              warningTrees: 1,
            },
            fileDescriptorCount: unavailableTreeMetric,
            ioReadBytes: unavailableTreeMetric,
            ioWriteBytes: unavailableTreeMetric,
            observedPeakRssBytes: {
              ...unavailableTreeMetric,
              budget: "declared_per_tree_limit",
            },
            processCount: {
              ...unavailableTreeMetric,
              budget: "declared_per_tree_limit",
            },
            rssBytes: {
              ...unavailableTreeMetric,
              budget: "declared_per_tree_limit",
            },
            treeCount: 1,
          },
          pressure: "observed_pressure",
          supervision: { trackedTrees: 1, watcherFibers: 1 },
        },
      }).success,
    ).toBe(true);
  });

  it("requires partial metric state for mixed observation coverage", () => {
    const partialMetric = {
      availableTrees: 1,
      budget: "declared_per_tree_limit",
      maximumValue: 1024,
      state: "partial",
      unavailableTrees: 1,
      warningTrees: 0,
    } as const;
    const observations = {
      cpuTimeMilliseconds: partialMetric,
      fileDescriptorCount: partialMetric,
      ioReadBytes: partialMetric,
      ioWriteBytes: partialMetric,
      observedPeakRssBytes: partialMetric,
      processCount: partialMetric,
      rssBytes: partialMetric,
      treeCount: 2,
    } as const;
    const partialStatus = {
      ...status,
      processResources: {
        ...processResources,
        activeTrees: 2,
        admission: {
          ...processResources.admission,
          availableTrees: 126,
          usedTrees: 2,
        },
        observations,
        supervision: { trackedTrees: 2, watcherFibers: 2 },
      },
    } as const;

    expect(localNodeStatusResultSchema.safeParse(partialStatus).success).toBe(
      true,
    );
    expect(
      localNodeStatusResultSchema.safeParse({
        ...partialStatus,
        processResources: {
          ...partialStatus.processResources,
          observations: {
            ...observations,
            cpuTimeMilliseconds: { ...partialMetric, state: "available" },
          },
        },
      }).success,
    ).toBe(false);
  });

  it("reports missing cgroup delegation only without containment or admission", () => {
    const undelegated = {
      ...status,
      processResources: {
        ...processResources,
        admission: { ...processResources.admission, state: "unavailable" },
        capability: {
          hardLimitEnforcement: "unavailable",
          metricSampling: "unavailable",
          mode: "unavailable",
          observedPressureTermination: "disabled",
          releaseQualified: false,
          sourceCandidate: false,
        },
        nextStep: "run_node_in_delegated_cgroup",
        pressure: "cgroup_delegation_unavailable",
      },
    } as const;
    const accepts = (processResourcesOverride: object) =>
      localNodeStatusResultSchema.safeParse({
        ...undelegated,
        processResources: {
          ...undelegated.processResources,
          ...processResourcesOverride,
        },
      }).success;

    expect(localNodeStatusResultSchema.parse(undelegated)).toEqual(undelegated);
    // The defect: hard limits claimed while every launch fails closed.
    expect(accepts({ capability: processResources.capability })).toBe(false);
    expect(
      accepts({
        capability: {
          hardLimitEnforcement: "enforced",
          metricSampling: "host_sampled",
          mode: "hard_containment",
          observedPressureTermination: "disabled",
          releaseQualified: false,
          sourceCandidate: true,
        },
      }),
    ).toBe(false);
    expect(accepts({ admission: processResources.admission })).toBe(false);
    expect(accepts({ nextStep: "verify_native_host" })).toBe(false);
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: {
          ...processResources,
          nextStep: "run_node_in_delegated_cgroup",
        },
      }).success,
    ).toBe(false);
  });

  it("reports a kernel below the Landlock scopes only without containment or admission", () => {
    const oldKernel = {
      ...status,
      processResources: {
        ...processResources,
        admission: { ...processResources.admission, state: "unavailable" },
        capability: {
          hardLimitEnforcement: "unavailable",
          metricSampling: "unavailable",
          mode: "unavailable",
          observedPressureTermination: "disabled",
          releaseQualified: false,
          sourceCandidate: false,
        },
        nextStep: "upgrade_kernel",
        pressure: "landlock_scoped_unavailable",
      },
    } as const;
    const accepts = (processResourcesOverride: object) =>
      localNodeStatusResultSchema.safeParse({
        ...oldKernel,
        processResources: {
          ...oldKernel.processResources,
          ...processResourcesOverride,
        },
      }).success;

    expect(localNodeStatusResultSchema.parse(oldKernel)).toEqual(oldKernel);
    expect(accepts({ capability: processResources.capability })).toBe(false);
    expect(accepts({ admission: processResources.admission })).toBe(false);
    expect(accepts({ nextStep: "verify_native_host" })).toBe(false);
    expect(accepts({ pressure: "cgroup_delegation_unavailable" })).toBe(false);
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: { ...processResources, nextStep: "upgrade_kernel" },
      }).success,
    ).toBe(false);
  });

  it("carries what a Linux host gives the vendor sandboxes, and only known states", () => {
    const executorHost = {
      bubblewrap: "found",
      socat: "missing",
      userNamespaces: "no_nesting",
    } as const;
    const accepts = (value: object) =>
      localNodeStatusResultSchema.safeParse({ ...status, executorHost: value })
        .success;

    expect(
      localNodeStatusResultSchema.parse({ ...status, executorHost }),
    ).toEqual({ ...status, executorHost });
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
    expect(accepts({ ...executorHost, bubblewrap: "unknown" })).toBe(false);
    expect(accepts({ ...executorHost, userNamespaces: "nested" })).toBe(false);
    expect(accepts({ bubblewrap: "found", socat: "found" })).toBe(false);
    expect(accepts({ ...executorHost, path: "/usr/bin/bwrap" })).toBe(false);
    (["inside_tmp", "outside_tmp", "unreadable"] as const).forEach(
      (readDenials) => {
        expect(accepts({ ...executorHost, readDenials })).toBe(true);
      },
    );
    expect(accepts({ ...executorHost, readDenials: "inside" })).toBe(false);
    expect(accepts({ ...executorHost, readDenials: "/tmp" })).toBe(false);
  });

  it("carries the host reading with its time, and the release version, and refuses an invented value", () => {
    const host = {
      diskFreePercent: 61.5,
      loadPerCpu: 0.25,
      memoryAvailablePercent: 40,
      observedAt: "2026-11-18T12:00:00.000Z",
    };
    const accepts = (value: object) =>
      localNodeStatusResultSchema.safeParse({ ...status, ...value }).success;

    expect(
      localNodeStatusResultSchema.parse({ ...status, host, version: "0.1.0" }),
    ).toEqual({ ...status, host, version: "0.1.0" });
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
    expect(accepts({ host: { ...host, diskFreePercent: 101 } })).toBe(false);
    expect(accepts({ host: { ...host, memoryAvailablePercent: -1 } })).toBe(
      false,
    );
    expect(accepts({ host: { ...host, loadPerCpu: -0.1 } })).toBe(false);
    expect(accepts({ host: { ...host, observedAt: "now" } })).toBe(false);
    expect(accepts({ host: { diskFreePercent: 1, loadPerCpu: 0 } })).toBe(
      false,
    );
    expect(accepts({ host: { ...host, path: "/var/lib/maia" } })).toBe(false);
    expect(accepts({ version: "" })).toBe(false);
  });

  it("carries the full source commit of the Node's build, and refuses a short or named one", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const accepts = (value: string) =>
      localNodeStatusResultSchema.safeParse({ ...status, commit: value })
        .success;

    expect(localNodeStatusResultSchema.parse({ ...status, commit })).toEqual({
      ...status,
      commit,
    });
    expect(accepts("a".repeat(64))).toBe(true);
    expect(["0123456", "HEAD", commit.toUpperCase(), ""].map(accepts)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("carries the checkout of a development Node, with or without a branch, and refuses a short commit or an unsafe branch", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const accepts = (checkout: unknown) =>
      localNodeStatusResultSchema.safeParse({ ...status, checkout }).success;

    expect(
      localNodeStatusResultSchema.parse({
        ...status,
        checkout: { branch: "wt/fix-login", commit },
      }),
    ).toEqual({ ...status, checkout: { branch: "wt/fix-login", commit } });
    expect(accepts({ commit })).toBe(true);
    expect(
      [
        { commit: "0123456" },
        { branch: "", commit },
        { branch: "a b", commit },
        { branch: "x\n", commit },
        { branch: "b".repeat(256), commit },
        { branch: "main" },
      ].map(accepts),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("reports the approval kill switch as on or off, and nothing else", () => {
    const reported = (value: unknown) =>
      localNodeStatusResultSchema.safeParse({
        ...status,
        headlessApprovals: value,
      }).success;

    expect(reported("on")).toBe(true);
    expect(reported("off")).toBe(true);
    expect(reported("maybe")).toBe(false);
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
  });

  it("rejects capability claims that mix unavailable and source-candidate fields", () => {
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        processResources: {
          ...processResources,
          capability: {
            ...processResources.capability,
            sourceCandidate: false,
          },
        },
      }).success,
    ).toBe(false);
  });
});

describe("local-node installed harness union", () => {
  const installedHarnessRequest = {
    method: "harness.installed.list",
    parameters: {},
  } as const;
  const installedHarnessResult = {
    items: [
      {
        authorized: false,
        detected: true,
        displayName: "Codex",
        harnessId: "codex",
        selected: false,
        status: "detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Cursor",
        harnessId: "cursor",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Grok",
        harnessId: "grok",
        reason: "executable_not_found",
        selected: false,
        status: "not_detected",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Mistral Vibe",
        harnessId: "mistral-vibe",
        reason: "platform_unsupported",
        selected: false,
        status: "unsupported",
      },
      {
        authorized: false,
        detected: false,
        displayName: "Pi",
        harnessId: "pi",
        reason: "path_unsafe",
        selected: false,
        status: "indeterminate",
      },
    ],
    method: "harness.installed.list",
    schemaVersion: 2,
  } as const;

  it("joins the ordinary read request and success unions", () => {
    expect(
      localNodeRequestPayloadSchema.parse(installedHarnessRequest),
    ).toEqual(installedHarnessRequest);
    expect(localNodeRequestChannel(installedHarnessRequest)).toBe("ordinary");
    expect(localNodeSuccessResultSchema.parse(installedHarnessResult)).toEqual(
      installedHarnessResult,
    );
  });

  it("preserves existing method and success variants", () => {
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "context.show",
        parameters: {},
      }),
    ).toEqual({ method: "context.show", parameters: {} });
    expect(
      localNodeRequestChannel({ method: "context.show", parameters: {} }),
    ).toBe("ordinary");
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "node.status",
        parameters: {},
      }).method,
    ).toBe("node.status");
    expect(
      localNodeRequestPayloadSchema.parse({
        method: "runtime.probe",
        parameters: { runtime: "codex" },
      }),
    ).toEqual({
      method: "runtime.probe",
      parameters: { runtime: "codex" },
    });
    expect(localNodeStatusResultSchema.parse(status)).toEqual(status);
    expect(
      localNodeSuccessResultSchema.parse({
        accepted: true,
        method: "node.shutdown",
      }),
    ).toEqual({
      accepted: true,
      method: "node.shutdown",
    });
  });

  it("accepts only exact-loopback monitor bootstrap results as ordinary reads", () => {
    const request = {
      method: "monitor.bootstrap.create",
      parameters: {},
    } as const;
    const result = {
      expiresAt: "2026-08-17T12:01:00.000Z",
      instanceId: "instance_monitor",
      method: "monitor.bootstrap.create",
      url: `http://127.0.0.1:43123/#bootstrap=${"a".repeat(43)}`,
    } as const;
    expect(localNodeRequestPayloadSchema.parse(request)).toEqual(request);
    expect(localNodeRequestChannel(request)).toBe("ordinary");
    expect(monitorBootstrapCreateResultSchema.parse(result)).toEqual(result);
    expect(localNodeSuccessResultSchema.parse(result)).toEqual(result);
    expect(
      monitorBootstrapCreateResultSchema.safeParse({
        ...result,
        url: `http://localhost:43123/#bootstrap=${"a".repeat(43)}`,
      }).success,
    ).toBe(false);
  });

  it("names only the requested operation's issue, never every operation the request is not", () => {
    const parameters = {
      commandId: "command_host",
      executor: "claude-code",
      expectedRevision: "0",
      hostAuthority: true,
      role: "orchestrator",
      workspaceId: "workspace_01",
    };
    expect(() =>
      localNodeRequestPayloadSchema.parse({
        method: "session.create",
        parameters,
      }),
    ).toThrow(
      /^Expected host authority only for an executor Session without a worktree, Agent or Agent definition, in the worker role or as an orchestrator with an owner label; a permission mode only with host authority, at a value its kind supports\n {2}at \["parameters"\]$/u,
    );
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "session.create",
        parameters,
      }).success,
    ).toBe(false);
    expect(() =>
      localNodeRequestPayloadSchema.parse({
        method: "session.nothing",
        parameters: {},
      }),
    ).toThrow('{ readonly "method": "session.create", ... }');
  });

  it("rejects inventory mutation-shaped input and extra parameters", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "harness.installed.list",
        parameters: { harnessId: "codex", select: true },
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "harness.selection.set",
        parameters: {},
      }).success,
    ).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...installedHarnessResult,
        items: installedHarnessResult.items.slice(0, 3),
      }).success,
    ).toBe(false);
  });
});

describe("local-node W2 worktree request union", () => {
  const requests = [
    {
      method: "execution.checkpoint.create",
      parameters: {
        commandId: "command_checkpoint",
        expectedInstanceRevision: "1",
        instanceId: "exec_worktree",
      },
    },
    {
      method: "execution.checkpoint.show",
      parameters: { checkpointId: "checkpoint_worktree" },
    },
    {
      method: "execution.worktree.create",
      parameters: {
        baseRevision: "a".repeat(40),
        commandId: "command_create",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_worktree",
        repositoryId: "repository_worktree",
      },
    },
    {
      method: "execution.worktree.import",
      parameters: {
        commandId: "command_import",
        expectedProjectRevision: "1",
        kind: "git-worktree",
        projectId: "project_worktree",
        repositoryId: "repository_worktree",
        rootPath: "/tmp/worktree",
      },
    },
    {
      method: "execution.worktree.reconcile",
      parameters: {
        commandId: "command_reconcile",
        expectedOperationRevision: "1",
        operationId: "operation_worktree",
      },
    },
    {
      method: "execution.worktree.remove.apply",
      parameters: {
        commandId: "command_remove",
        expectedWorkspaceRevision: "1",
        planDigest: `sha256:${"a".repeat(64)}`,
        planId: "plan_worktree",
        workspaceId: "workspace_worktree",
      },
    },
    {
      method: "execution.worktree.remove.plan",
      parameters: { workspaceId: "workspace_worktree" },
    },
    {
      method: "execution.worktree.status",
      parameters: { workspaceId: "workspace_worktree" },
    },
    {
      method: "execution.relocation.plan",
      parameters: {
        expectedFencingEpoch: "1",
        expectedPlacementRevision: "1",
        expectedSessionRevision: "1",
        sessionId: "session_01",
        targetProfileId: "execution_profile_local_host",
      },
    },
    {
      method: "execution.relocation.apply",
      parameters: {
        commandId: "command_relocation",
        expectedFencingEpoch: "1",
        expectedPlacementRevision: "1",
        expectedSessionRevision: "1",
        planDigest: `sha256:${"a".repeat(64)}`,
        planId: "plan_relocation",
        sessionId: "session_01",
      },
    },
    {
      method: "execution.relocation.show",
      parameters: { relocationId: "relocation_01" },
    },
    {
      method: "execution.relocation.reconcile",
      parameters: {
        commandId: "command_relocation_reconcile",
        expectedOperationRevision: "1",
        relocationId: "relocation_01",
      },
    },
  ] as const;

  it("admits every exact candidate request on the ordinary channel", () => {
    expect(
      requests.map((request) => ({
        channel: localNodeRequestChannel(request),
        request: localNodeRequestPayloadSchema.parse(request),
      })),
    ).toEqual(requests.map((request) => ({ channel: "ordinary", request })));
  });

  it("rejects caller-selected paths and authority fields outside their schemas", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        ...requests[0],
        parameters: {
          ...requests[0].parameters,
          rootPath: "/tmp/forged",
        },
      }).success,
    ).toBe(false);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        ...requests[2],
        parameters: {
          ...requests[2].parameters,
          branch: "caller-selected",
          plannedPath: "/tmp/forged",
        },
      }).success,
    ).toBe(false);
  });
});

describe("local-node request channels", () => {
  it("routes lifecycle control separately and keeps known work ordinary", () => {
    expect(
      localNodeRequestChannel(
        localNodeRequestPayloadSchema.parse({
          method: "node.status",
          parameters: {},
        }),
      ),
    ).toBe("control");
    expect(
      localNodeRequestChannel(
        localNodeRequestPayloadSchema.parse({
          method: "node.shutdown",
          parameters: {},
        }),
      ),
    ).toBe("control");
    const terminalRead = {
      method: "terminal.read",
      parameters: {
        afterChunkCursor: "0",
        limit: 1,
        terminalId: "terminal_contract_01",
      },
    } as const;
    expect(
      localNodeRequestChannel(
        localNodeRequestPayloadSchema.parse(terminalRead),
      ),
    ).toBe("ordinary");
    expect(
      localNodeRequestPayloadSchema.safeParse({
        ...terminalRead,
        parameters: { ...terminalRead.parameters, executable: "/bin/sh" },
      }).success,
    ).toBe(false);
    const turnInterrupt = {
      method: "turn.interrupt",
      parameters: {
        commandId: "command_turn_01",
        expectedRevision: "3",
        turnId: "turn_01",
      },
    } as const;
    expect(localNodeRequestPayloadSchema.parse(turnInterrupt)).toEqual(
      turnInterrupt,
    );
    expect(localNodeRequestChannel(turnInterrupt)).toBe("ordinary");
    const turnInterruptResult = {
      delivery: "new",
      method: "turn.interrupt",
      receipt: {
        actorId: "actor_local_user",
        aggregateRevision: "1",
        commandId: "command_turn_01",
        createdAt: "2026-08-10T08:00:00.000Z",
        eventCursor: "8",
        method: "turn.interrupt",
        receiptId: "receipt_turn_01",
        schemaVersion: 1,
        state: "succeeded",
        target: { id: "turn_01", type: "turn" },
        updatedAt: "2026-08-10T08:00:00.000Z",
      },
      turn: {
        createdAt: "2026-08-10T08:00:00.000Z",
        id: "turn_01",
        input: { text: "Inspect the repository.", type: "text" },
        revision: "5",
        schemaVersion: 1,
        sessionId: "session_01",
        sessionRevision: "4",
        state: "running",
        updatedAt: "2026-08-10T08:00:00.000Z",
      },
    } as const;
    expect(localNodeSuccessResultSchema.parse(turnInterruptResult)).toEqual(
      turnInterruptResult,
    );
    expect(
      localNodeRequestPayloadSchema.safeParse({
        ...turnInterrupt,
        parameters: {
          ...turnInterrupt.parameters,
          runtimeTurnId: "codex_turn_01",
        },
      }).success,
    ).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...turnInterruptResult,
        phase: "prepared",
      }).success,
    ).toBe(false);
  });

  it("strictly rejects a caller-selected orchestration sender", () => {
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "run.question.open",
        parameters: {
          body: "Choose a path",
          commandId: "command_question_open",
          coordinatorEpoch: 1,
          dispatchId: "dispatch_01",
          expectedDispatchRevision: "1",
          expectedRunRevision: "1",
          runId: "run_01",
          sender: {
            actorId: "actor_local_user",
            kind: "dispatch",
          },
          subject: "Decision needed",
        },
      }).success,
    ).toBe(false);
  });
});

describe("local-node request method catalog", () => {
  it("owns one catalog and partitions receipt list filters without overlap", () => {
    expect(new Set(LOCAL_NODE_REQUEST_METHODS).size).toBe(
      LOCAL_NODE_REQUEST_METHODS.length,
    );
    expect(new Set(RECEIPT_LIST_FILTER_METHODS).size).toBe(
      RECEIPT_LIST_FILTER_METHODS.length,
    );
    expect(new Set(RECEIPT_LIST_NON_FILTER_METHODS).size).toBe(
      RECEIPT_LIST_NON_FILTER_METHODS.length,
    );
    expect(
      [
        ...RECEIPT_LIST_FILTER_METHODS,
        ...RECEIPT_LIST_NON_FILTER_METHODS,
      ].sort(),
    ).toEqual([...LOCAL_NODE_REQUEST_METHODS]);
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain("foo.bar");
    expect(RECEIPT_LIST_FILTER_METHODS).not.toContain("not.a.method");
    expect(RECEIPT_LIST_NON_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "integration.plan.codex",
        "integration.plan.pi-rpc",
        "integration.status.codex",
        "integration.status.pi-rpc",
        "monitor.bootstrap.create",
        "node.shutdown",
        "node.status",
        "receipt.get",
        "receipt.list",
      ]),
    );
    expect(RECEIPT_LIST_FILTER_METHODS).toEqual(
      expect.arrayContaining([
        "integration.apply.codex",
        "integration.apply.pi-rpc",
        "integration.remove.codex",
        "integration.remove.pi-rpc",
        "project.register",
        "run.create",
        "turn.interrupt",
        "turn.send",
      ]),
    );
    expect(RECEIPT_LIST_NON_FILTER_METHODS).not.toContain("turn.interrupt");
    expect(RECEIPT_LIST_FILTER_METHODS).toContain("turn.interrupt");
  });
});

describe("receipt list ordinary channel", () => {
  const receiptListRequest = {
    method: "receipt.list",
    parameters: {
      actor: "actor_local_user",
      limit: 8,
      method: "project.register",
    },
  } as const;
  const receiptListResult = {
    items: [
      {
        commandId: "command_01",
        createdAt: "2026-08-15T12:00:00.000Z",
        method: "project.register",
        receiptId: "receipt_01",
        state: "succeeded",
        target: { id: "project_01", type: "project" },
      },
    ],
    method: "receipt.list",
  } as const;

  it("joins the ordinary list request and success unions", () => {
    expect(localNodeRequestPayloadSchema.parse(receiptListRequest)).toEqual(
      receiptListRequest,
    );
    expect(localNodeRequestChannel(receiptListRequest)).toBe("ordinary");
    expect(localNodeSuccessResultSchema.parse(receiptListResult)).toEqual(
      receiptListResult,
    );
  });

  it("keeps keyed receipt.get on the same channel and rejects list payload leaks", () => {
    expect(
      localNodeRequestChannel({
        method: "receipt.get",
        parameters: { commandId: "command_01" },
      }),
    ).toBe("ordinary");
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "receipt.list",
        parameters: { limit: 8, result: true },
      }).success,
    ).toBe(false);
    expect(
      localNodeSuccessResultSchema.safeParse({
        ...receiptListResult,
        items: [
          {
            ...receiptListResult.items[0],
            requestDigest: "digest_01",
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("Node API auxiliary Invocation authentication", () => {
  const authentication = {
    credential: "b".repeat(43),
    scheme: "maia.invocation-attachment/v1",
  } as const;

  it("accepts an exact base64url credential for the request header", () => {
    expect(nodeApiInvocationAuthenticationSchema.parse(authentication)).toEqual(
      authentication,
    );
  });

  it.each([
    "b".repeat(42),
    "b".repeat(44),
    `${"b".repeat(42)}=`,
    `${"b".repeat(42)}+`,
  ])("rejects malformed auxiliary credential %s", (credential) => {
    expect(
      nodeApiInvocationAuthenticationSchema.safeParse({
        ...authentication,
        credential,
      }).success,
    ).toBe(false);
  });
});

describe("local-node operation error codes", () => {
  it.each(["deadline_exceeded", "outcome_unknown", "saturated"] as const)(
    "preserves the %s machine category",
    (code) => {
      expect(localNodeOperationErrorCodeSchema.parse(code)).toBe(code);
    },
  );

  it("rejects adjacent and legacy-generic categories", () => {
    expect(
      localNodeOperationErrorCodeSchema.safeParse("deadline").success,
    ).toBe(false);
    expect(
      localNodeOperationErrorCodeSchema.safeParse("transport_failure").success,
    ).toBe(false);
  });
});

describe("admission caps status", () => {
  it("accepts bounded effective caps and older Nodes without caps", () => {
    const admissionCaps = {
      defaultAccountSessions: 2,
      maximumActiveSessions: 64,
    };
    expect(
      localNodeStatusResultSchema.parse({ ...status, admissionCaps })
        .admissionCaps,
    ).toEqual(admissionCaps);
    expect(
      localNodeStatusResultSchema.parse(status).admissionCaps,
    ).toBeUndefined();
  });
  it.each([0, 65, 1.5])("rejects invalid status cap %s", (value) => {
    const defaults = { defaultAccountSessions: 2, maximumActiveSessions: 8 };
    ["maximumActiveSessions", "defaultAccountSessions"].forEach((field) => {
      expect(
        localNodeStatusResultSchema.safeParse({
          ...status,
          admissionCaps: {
            ...defaults,
            [field]: value,
          },
        }).success,
      ).toBe(false);
    });
  });
  it("rejects excess fields", () => {
    expect(
      localNodeStatusResultSchema.safeParse({
        ...status,
        admissionCaps: {
          defaultAccountSessions: 2,
          extra: true,
          maximumActiveSessions: 8,
        },
      }).success,
    ).toBe(false);
  });
});
