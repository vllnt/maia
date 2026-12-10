import {
  EXECUTOR_IDS,
  remoteNodeListResultSchema,
  sessionEffortLevels,
} from "@maiaos/protocol";
import type {
  ConnectionDetectResult,
  ConnectionListResult,
  RemoteNodeListResult,
} from "@maiaos/sdk";
import { describe, expect, it } from "vitest";

import { remoteNodeRecord } from "../../testing/remote-node-fixtures";
import {
  after,
  connectionRecord,
  gatewayRecord,
  HOUR,
  NOW,
} from "../../testing/usage-fixtures";

import {
  pickerOfferOf,
  type PickerSources,
  THIS_NODE,
  withThisMachineLoad,
} from "./offer";

type ConnectionRecord = ConnectionListResult["items"][number];
type Detected = ConnectionDetectResult["executors"][number];

/** The fixtures build the Node's records field by field; the SDK decodes the real ones. */
const record = (value: object) => value as ConnectionRecord;

/** Models as a Connection lists them, by id alone. */
const listed = (...ids: readonly string[]) => ids.map((id) => ({ id }));

const detected = (
  executor: Detected["executor"],
  fields: Partial<Detected> = {},
): Detected => ({
  auth: "vendor-login",
  binary: { found: true, onNodePath: true, path: `/usr/bin/${executor}` },
  executableApproved: true,
  executor,
  ...fields,
});

const detection = (
  claude: Detected,
  codex: Detected,
): ConnectionDetectResult => ({
  executors: [claude, codex],
  method: "connection.detect",
});

const sourcesOf = (fields: Partial<PickerSources> = {}): PickerSources => ({
  connections: [
    record(connectionRecord("conn_claude", "claude")),
    record(
      connectionRecord("conn_codex", "codex", { executor: EXECUTOR_IDS.codex }),
    ),
  ],
  detected: detection(
    detected(EXECUTOR_IDS.claudeCode),
    detected(EXECUTOR_IDS.codex),
  ),
  models: new Map(),
  now: NOW,
  ...fields,
});

/** A Claude Code account `maia login` set up, which keeps its own sign-in. */
const managed = (fields: object = {}) =>
  record(
    connectionRecord("conn_managed", "managed", {
      configRoot: { kind: "maia-managed", path: "/home/example/.maia/c" },
      ...fields,
    }),
  );

/** Why each offered executor cannot start, in order. */
const reasons = (sources: PickerSources) =>
  pickerOfferOf(sources).executors.map(({ unavailable }) => unavailable);

describe("pickerOfferOf", () => {
  it("offers each vendor executor with the protocol's effort levels and permission modes, through its account", () => {
    const offer = pickerOfferOf(sourcesOf());
    expect(offer.executors.map(({ id }) => id)).toEqual([
      EXECUTOR_IDS.claudeCode,
      EXECUTOR_IDS.codex,
    ]);
    expect(offer.executors[0]).toMatchObject({
      anyModel: true,
      connectionId: "conn_claude",
      efforts: sessionEffortLevels(EXECUTOR_IDS.claudeCode),
      label: "Claude Code",
      models: [],
    });
    expect(offer.executors[0]?.permissions).toContain("plan");
    expect(offer.executors[0]?.unavailable).toBeUndefined();
    expect(offer.worktrees).toBe(true);
    expect(offer.machines).toBeUndefined();
  });

  it("offers the models each vendor account listed, through that account", () => {
    const offer = pickerOfferOf(
      sourcesOf({
        models: new Map([
          ["conn_claude", listed("opus", "sonnet", "haiku")],
          ["conn_codex", listed("gpt-5.5")],
        ]),
      }),
    );
    expect(
      offer.executors.map(({ anyModel, connectionId, models }) => [
        connectionId,
        anyModel,
        models,
      ]),
    ).toEqual([
      ["conn_claude", true, ["opus", "sonnet", "haiku"]],
      ["conn_codex", true, ["gpt-5.5"]],
    ]);
  });

  it("keeps the Node's name and efforts of each model, the first list's where two name one", () => {
    const offer = pickerOfferOf(
      sourcesOf({
        models: new Map([
          [
            "conn_codex",
            [
              {
                defaultEffort: "medium" as const,
                displayName: "GPT-5.5",
                efforts: ["low", "medium"] as const,
                id: "gpt-5.5",
              },
              { id: "gpt-5.5-mini" },
              { displayName: "Again", id: "gpt-5.5" },
            ],
          ],
        ]),
      }),
    );
    const codex = offer.executors.find(
      ({ connectionId }) => connectionId === "conn_codex",
    );
    expect(codex?.models).toEqual(["gpt-5.5", "gpt-5.5-mini"]);
    expect(codex?.modelFacts).toEqual(
      new Map([
        [
          "gpt-5.5",
          {
            defaultEffort: "medium",
            efforts: ["low", "medium"],
            name: "GPT-5.5",
          },
        ],
      ]),
    );
  });

  it("gives each detected executor its status: green ready, yellow update, red missing or signed out", () => {
    const update = {
      policy: "notify" as const,
      proposal: {
        command: "maia connection update codex-cli",
        kind: "update-available" as const,
      },
    };
    const statuses = (sources: PickerSources) =>
      pickerOfferOf(sources).executors.map(({ status }) =>
        status === undefined ? undefined : [status.label, status.tone],
      );
    expect(statuses(sourcesOf())).toEqual([
      ["Ready", "ok"],
      ["Ready", "ok"],
    ]);
    expect(
      statuses(
        sourcesOf({
          detected: detection(
            detected(EXECUTOR_IDS.claudeCode, { auth: "none" }),
            detected(EXECUTOR_IDS.codex, { upkeep: update }),
          ),
        }),
      ),
    ).toEqual([
      ["Signed out", "broken"],
      ["Update available", "needs-you"],
    ]);
    expect(
      statuses(
        sourcesOf({
          detected: detection(
            detected(EXECUTOR_IDS.claudeCode, {
              binary: { found: false },
              executableApproved: false,
            }),
            detected(EXECUTOR_IDS.codex),
          ),
        }),
      )[0],
    ).toEqual(["Not installed", "broken"]);
    expect(statuses(sourcesOf({ detected: undefined }))).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("says why an executor cannot start: signed out, not approved, no account, disabled, usage limit", () => {
    expect(
      reasons(
        sourcesOf({
          detected: detection(
            detected(EXECUTOR_IDS.claudeCode, { auth: "none" }),
            detected(EXECUTOR_IDS.codex, { executableApproved: false }),
          ),
        }),
      ),
    ).toEqual(["Signed out", "Found, not approved"]);
    expect(reasons(sourcesOf({ connections: [] }))).toEqual([
      "No account",
      "No account",
    ]);
    expect(
      reasons(sourcesOf({ connections: [], detected: undefined })),
    ).toEqual([]);
    expect(
      reasons(
        sourcesOf({
          connections: [
            record(
              connectionRecord("conn_claude", "claude", { state: "disabled" }),
            ),
            record(
              connectionRecord("conn_codex", "codex", {
                executor: EXECUTOR_IDS.codex,
                limitedUntil: after(2 * HOUR),
              }),
            ),
          ],
        }),
      ),
    ).toEqual(["Account disabled", "Usage limit until 14:00 UTC"]);
  });

  it("reads the CLI's own sign-in for its system account alone, and a refused usage read for any account", () => {
    const cliSignedOut = detection(
      detected(EXECUTOR_IDS.claudeCode, { auth: "none" }),
      detected(EXECUTOR_IDS.codex),
    );
    const [claude] = pickerOfferOf(
      sourcesOf({ connections: [managed()], detected: cliSignedOut }),
    ).executors;
    expect(claude).toMatchObject({ status: { label: "Ready", tone: "ok" } });
    expect(claude?.unavailable).toBeUndefined();
    const refused = {
      usage: {
        checkedAt: "2026-11-24T09:00:00.000Z",
        unavailable: { reason: "signed_out" },
        windows: [],
      },
    };
    expect(
      pickerOfferOf(sourcesOf({ connections: [managed(refused)] }))
        .executors[0],
    ).toMatchObject({
      status: { label: "Signed out", tone: "broken" },
      unavailable: "Signed out",
    });
  });

  it("leaves out a vendor CLI the Node neither found nor has an account for", () => {
    const offer = pickerOfferOf(
      sourcesOf({
        connections: [record(connectionRecord("conn_claude", "claude"))],
        detected: detection(
          detected(EXECUTOR_IDS.claudeCode),
          detected(EXECUTOR_IDS.codex, { binary: { found: false } }),
        ),
      }),
    );
    expect(offer.executors.map(({ id }) => id)).toEqual([
      EXECUTOR_IDS.claudeCode,
    ]);
  });

  it("offers the gateway accounts as one executor with their listed models, each once", () => {
    const offer = pickerOfferOf(
      sourcesOf({
        connections: [
          record(gatewayRecord("gw_a", "gw-a")),
          record(gatewayRecord("gw_b", "gw-b")),
        ],
        detected: detection(
          detected(EXECUTOR_IDS.claudeCode, { binary: { found: false } }),
          detected(EXECUTOR_IDS.codex, { binary: { found: false } }),
        ),
        models: new Map([
          ["gw_a", listed("m-1", "m-2")],
          ["gw_b", listed("m-2", "m-3")],
        ]),
      }),
    );
    expect(offer.executors).toEqual([
      expect.objectContaining({
        connectionId: "gw_a",
        connectionOnly: true,
        id: "gateway",
        modelAccounts: new Map([
          ["m-1", "gw_a"],
          ["m-2", "gw_a"],
          ["m-3", "gw_b"],
        ]),
        models: ["m-1", "m-2", "m-3"],
      }),
    ]);
  });

  it("lists this Node and each registered machine, which says why no Session starts there yet", () => {
    const node = (name: string, state: string) =>
      remoteNodeRecord(name, state, {
        executors: [
          {
            executor: EXECUTOR_IDS.codex,
            source: "discovered",
            state: "available",
          },
        ],
      });
    const remote: RemoteNodeListResult = remoteNodeListResultSchema.parse({
      method: "node.remote.list",
      nodes: [
        node("builder", "ready"),
        node("fresh", "installing"),
        node("old", "removed"),
      ],
    });
    const machines = pickerOfferOf(sourcesOf({ remote })).machines ?? [];
    expect(
      machines.map(({ id, online, reason }) => [id, online, reason]),
    ).toEqual([
      [THIS_NODE, true, undefined],
      [
        "builder",
        true,
        "The Node cannot start a Session on another machine yet",
      ],
      ["fresh", false, "Installing"],
    ]);
    expect(machines.every(({ loadUnknown }) => loadUnknown === true)).toBe(
      true,
    );
    expect(machines[1]?.executors).toEqual([EXECUTOR_IDS.codex]);
  });
});

const machine = (id: string) => ({
  executors: [],
  id,
  load: 0,
  loadUnknown: true as const,
  name: id,
  online: true,
});

describe("withThisMachineLoad", () => {
  const offer = {
    executors: [],
    machines: [machine(THIS_NODE), machine("builder")],
  };

  it("puts the live load on this Node alone, and drops the unknown mark", () => {
    const [here, there] =
      withThisMachineLoad(offer, { load: 0.4 }).machines ?? [];
    expect(here).toMatchObject({ load: 0.4, name: THIS_NODE });
    expect(here?.loadUnknown).toBeUndefined();
    expect(there).toEqual(machine("builder"));
  });

  it("keeps the unknown mark while the Node reports no load, and an offer with no machines", () => {
    expect(
      withThisMachineLoad(offer, { load: 0, loadUnknown: true }).machines?.[0],
    ).toEqual(machine(THIS_NODE));
    const bare = { executors: [] };
    expect(withThisMachineLoad(bare, { load: 0.4 })).toBe(bare);
  });
});
