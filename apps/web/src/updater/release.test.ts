import type {
  NodeUpdateCheckResult,
  NodeUpdatePolicyGetResult,
} from "@maiaos/sdk";
import { Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  type Fact,
  type Part,
  POLICY_LABELS,
  POLICY_MEANINGS,
  policyChange,
  type PolicyDisplay,
  releaseDisplay,
  type ReleaseInput,
  UNREADABLE_NOTE,
  UPDATE_POLICIES,
} from "./release";

/** The JSON null the Node gives for a field it has no value for. */
const NIL = Option.getOrNull(Option.none());

const CHECK: NodeUpdateCheckResult = {
  available: "0.5.0",
  channel: "canary",
  checkedAt: "2026-11-25T06:00:00.000Z",
  current: "0.4.0",
  method: "node.update.check",
  node: "here",
  paused: NIL,
  policy: { revision: "3", value: "notify" },
  requested: NIL,
  revision: "1",
  web: NIL,
};

const POLICY: NodeUpdatePolicyGetResult = {
  method: "node.update.policy.get",
  revision: "3",
  value: "notify",
};

const ready = <TValue>(value: TValue): Part<TValue> => ({
  status: "ready",
  value,
});

const RUNNING = { paused: false } as const;

const display = (input: Partial<ReleaseInput> = {}) =>
  releaseDisplay({
    check: ready(CHECK),
    pause: RUNNING,
    policy: ready(POLICY),
    record: { name: "here", version: "0.4.0" },
    ...input,
  });

const factOf = (facts: readonly Fact[], key: Fact["key"]) =>
  facts.find((fact) => fact.key === key);

const availableFacts = (input: Partial<ReleaseInput> = {}) => {
  const { available } = display(input);
  if (available.kind !== "ready") throw new Error("The check was refused.");
  return available;
};

const readyPolicy = (input: Partial<ReleaseInput> = {}) => {
  const { policy } = display(input);
  if (policy.kind !== "ready") throw new Error("The policy was refused.");
  return policy;
};

describe("the Version lines the check adds", () => {
  it("names the channel and the version the connected Node runs", () => {
    expect(display().version).toStrictEqual([
      { key: "channel", label: "Channel", value: "canary" },
      { key: "running", label: "Running", value: "0.4.0" },
    ]);
  });

  it("names no running version beside a record that is not the connected Node", () => {
    expect(
      display({ record: { name: "other", version: "0.3.0" } }).version,
    ).toStrictEqual([{ key: "channel", label: "Channel", value: "canary" }]);
    expect(
      display({ check: ready({ ...CHECK, node: NIL }) }).version,
    ).toHaveLength(1);
  });

  it("speaks of the connected Node when the updater lists no record", () => {
    const { version } = releaseDisplay({
      check: ready({ ...CHECK, node: NIL }),
      pause: RUNNING,
      policy: ready(POLICY),
    });
    expect(factOf(version, "running")?.value).toBe("0.4.0");
  });
});

describe("the Available place", () => {
  it("names a release the Node does not run, and when the updater checked", () => {
    const { facts, release } = availableFacts();
    expect(release).toBe("available");
    expect(factOf(facts, "release")?.value).toBe("0.5.0");
    expect(factOf(facts, "checked")).toStrictEqual({
      dateTime: "2026-11-25T06:00:00.000Z",
      key: "checked",
      label: "Checked",
      value: "2026-11-25 06:00 UTC",
    });
  });

  it("says Up to date when the release found is the version the Node runs", () => {
    const { facts, release } = availableFacts({
      check: ready({ ...CHECK, available: "0.4.0" }),
    });
    expect(release).toBe("up-to-date");
    expect(factOf(facts, "release")?.value).toBe("Up to date");
  });

  it("says none recorded and not checked before the updater's first run, and never Up to date", () => {
    const { facts, release } = availableFacts({
      check: ready({ ...CHECK, available: NIL, checkedAt: NIL }),
    });
    expect(release).toBe("none");
    expect(factOf(facts, "release")?.value).toBe("None recorded yet");
    expect(factOf(facts, "checked")).toStrictEqual({
      key: "checked",
      label: "Checked",
      value: "Not checked yet",
    });
  });

  it("compares a record that is not the connected Node with the version the updater recorded", () => {
    expect(
      availableFacts({ record: { name: "other", version: "0.5.0" } }).release,
    ).toBe("up-to-date");
    expect(
      availableFacts({ record: { name: "other", version: "0.3.0" } }).release,
    ).toBe("available");
  });

  it("names the release without a comparison when it knows no version to compare", () => {
    const { facts, release } = availableFacts({ record: { name: "other" } });
    expect(release).toBe("recorded");
    expect(factOf(facts, "release")?.value).toBe("0.5.0");
  });
});

describe("the Policy place", () => {
  it.each(UPDATE_POLICIES)(
    "selects %s when the Node returns it, with its meaning",
    (value) => {
      const policy = readyPolicy({
        policy: ready({ ...POLICY, revision: "7", value }),
      });
      expect(policy).toStrictEqual({
        kind: "ready",
        revision: "7",
        value,
      });
      expect(POLICY_LABELS[value]).toMatch(/^[A-Z][a-z]+$/u);
      expect(POLICY_MEANINGS[value]).not.toBe("");
    },
  );

  it("shows an unreadable policy as the value the Node applies, with a note", () => {
    const policy = readyPolicy({
      policy: ready({ ...POLICY, unreadable: true, value: "manual" }),
    });
    expect(policy.value).toBe("manual");
    expect(policy.unreadableNote).toBe(UNREADABLE_NOTE);
  });

  it("says a pause wins over the policy, with the reason when the Node kept one", () => {
    expect(
      readyPolicy({ pause: { paused: true, reason: "release freeze" } })
        .pauseNote,
    ).toBe(
      "Updates are paused, and a pause wins over the policy: nothing installs until updates resume. Reason: release freeze",
    );
    expect(readyPolicy({ pause: { paused: true } }).pauseNote).toBe(
      "Updates are paused, and a pause wins over the policy: nothing installs until updates resume.",
    );
    expect(readyPolicy().pauseNote).toBeUndefined();
  });
});

describe("a refused read", () => {
  it("leaves its place unavailable in the Node's words, and shows no value", () => {
    const refused = display({
      check: {
        failure: { kind: "refused", text: "This Node has no update check." },
        status: "failed",
      },
      policy: {
        failure: {
          kind: "denied",
          text: "The reader role may not do this.",
        },
        status: "failed",
      },
    });
    expect(refused).toStrictEqual({
      available: {
        kind: "unavailable",
        text: "This Node has no update check.",
        title: "Not available",
      },
      policy: {
        kind: "unavailable",
        text: "The reader role may not do this.",
        title: "Not available to this session",
      },
      version: [],
    });
  });
});

describe("the change a press asks for", () => {
  const shown: PolicyDisplay = {
    kind: "ready",
    revision: "3",
    value: "notify",
  };

  it("carries the chosen policy under the revision on screen", () => {
    expect(policyChange(shown, "manual")).toStrictEqual({
      revision: "3",
      value: "manual",
    });
    expect(policyChange(shown, "automatic")).toStrictEqual({
      revision: "3",
      value: "automatic",
    });
  });

  it("asks for nothing for the value already set, a cleared choice, or another word", () => {
    expect(policyChange(shown, "notify")).toBeUndefined();
    expect(policyChange(shown, "")).toBeUndefined();
    expect(policyChange(shown, "always")).toBeUndefined();
  });

  it("asks for nothing when the Node gave no policy to change", () => {
    expect(
      policyChange(
        { kind: "unavailable", text: "No.", title: "Not available" },
        "manual",
      ),
    ).toBeUndefined();
  });
});
