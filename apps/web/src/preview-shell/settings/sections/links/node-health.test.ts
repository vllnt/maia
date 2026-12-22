import { describe, expect, it } from "vitest";

import type { NodeStatus, UpdateCheck } from "../..";

import { reachText, sandboxText, storageText, updateView } from "./node-health";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const NODE: NodeStatus = {
  instanceId: "instance_1",
  lifecycle: "ready",
  profile: "default",
  startedAt: "2026-11-24T08:12:00Z",
  storage: { integrity: "ok", schemaVersion: 88 },
};

const UPDATE: UpdateCheck = {
  channel: "canary",
  checkedAt: "2026-11-25T20:00:00Z",
  current: "1.0.0",
  paused: false,
  policy: "notify",
};

const NEVER_CHECKED: UpdateCheck = {
  channel: "canary",
  current: "1.0.0",
  paused: false,
  policy: "notify",
};

describe("storageText", () => {
  it("reports integrity with the schema version", () => {
    expect(storageText(NODE)).toBe("Healthy, schema 88");
    expect(
      storageText({
        ...NODE,
        storage: { integrity: "unavailable", schemaVersion: 7 },
      }),
    ).toBe("Unavailable, schema 7");
  });
});

describe("sandboxText", () => {
  const HOST = {
    bubblewrap: "found",
    socat: "found",
    userNamespaces: "allowed",
  } as const;

  it("warns when a read denial lies inside /tmp, where Codex cannot mount it", () => {
    expect(
      sandboxText({ executorHost: { ...HOST, readDenials: "inside_tmp" } }),
    ).toBe(
      "bubblewrap found · socat found · user namespaces allowed · read denials inside /tmp (refuses Codex)",
    );
    expect(
      sandboxText({ executorHost: { ...HOST, readDenials: "outside_tmp" } }),
    ).toBe("bubblewrap found · socat found · user namespaces allowed");
    expect(
      sandboxText({ executorHost: { ...HOST, readDenials: "unreadable" } }),
    ).toBe(
      "bubblewrap found · socat found · user namespaces allowed · read denials unreadable (refuses Codex)",
    );
  });
});

describe("reachText", () => {
  it("says the listener is off, and what that means", () => {
    expect(reachText({ state: "off" })).toBe(
      "Off: the Node listens on this machine only",
    );
  });

  it("names the address while listening", () => {
    expect(
      reachText({
        bind: { address: "192.0.2.7", port: 4400 },
        state: "listening",
      }),
    ).toBe("Listening on 192.0.2.7:4400");
    expect(reachText({ state: "listening" })).toBe("Listening");
  });

  it("carries the error code of a failed open", () => {
    expect(reachText({ code: "address_in_use", state: "failed" })).toBe(
      "Failed to open (address_in_use)",
    );
    expect(reachText({ state: "failed" })).toBe("Failed to open");
  });
});

describe("updateView", () => {
  it("is up to date when nothing newer was found", () => {
    expect(updateView(UPDATE, NOW)).toEqual({
      checked: "2h ago",
      headline: { label: "Up to date", tone: "ok" },
    });
  });

  it("names the release that is available", () => {
    expect(updateView({ ...UPDATE, available: "1.1.0" }, NOW).headline).toEqual(
      {
        label: "1.1.0 available",
        tone: "needs-you",
      },
    );
  });

  it("is up to date when the available release is the current one", () => {
    expect(
      updateView({ ...UPDATE, available: "1.0.0" }, NOW).headline.label,
    ).toBe("Up to date");
  });

  it("says paused before anything else", () => {
    expect(
      updateView({ ...UPDATE, available: "1.1.0", paused: true }, NOW).headline,
    ).toEqual({ label: "Updates paused", tone: "off" });
  });

  it("says when no check has run", () => {
    expect(updateView(NEVER_CHECKED, NOW).checked).toBe("Not checked yet");
  });
});
