import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { PolicyDisplay, RollbackFlow } from "../../updater";

import { PolicyControl } from "./policy";
import { previewOf } from "./rollback-dialog";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const policyMarkup = (
  display: PolicyDisplay,
  { busy = false, failure }: { busy?: boolean; failure?: string } = {},
) =>
  renderToStaticMarkup(
    <PolicyControl
      busy={busy}
      display={display}
      {...(failure === undefined ? {} : { failure })}
      onChoose={ignore}
    />,
  );

describe("the Policy part", () => {
  it.each(["automatic", "notify", "manual"] as const)(
    "selects %s, the value the Node returned, and only it",
    (value) => {
      const markup = policyMarkup({ kind: "ready", revision: "3", value });
      ["Automatic", "Notify", "Manual"].forEach((choice) => {
        expect(markup).toContain(`>${choice}</button>`);
      });
      expect(markup.match(/aria-checked="true"/gu)).toHaveLength(1);
      const label = `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
      expect(markup).toMatch(
        new RegExp(`aria-checked="true"[^>]*>${label}</button>`, "u"),
      );
      expect(markup).not.toContain(' disabled=""');
    },
  );

  it("is disabled while a change is in flight", () => {
    const markup = policyMarkup(
      { kind: "ready", revision: "3", value: "notify" },
      { busy: true },
    );
    expect(markup).toContain('aria-busy="true"');
    // Each choice also holds a hidden form radio, disabled with it.
    expect(markup.match(/<button[^>]* disabled=""/gu)?.length).toBe(3);
  });

  it("notes an unreadable policy and a pause that wins, under the control", () => {
    const markup = policyMarkup({
      kind: "ready",
      pauseNote: "Updates are paused. Reason: release freeze",
      revision: "3",
      unreadableNote: "The Node could not read its policy file.",
      value: "manual",
    });
    expect(markup).toContain('data-testid="policy-unreadable"');
    expect(markup).toContain('data-testid="policy-paused"');
    expect(markup).toContain("release freeze");
  });

  it("shows a refused change in the Node's words, as an alert", () => {
    const markup = policyMarkup(
      { kind: "ready", revision: "3", value: "notify" },
      { failure: "The update policy changed after this revision was read." },
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain(
      "The update policy changed after this revision was read.",
    );
  });

  it("shows a refused read with no control and no value", () => {
    const markup = policyMarkup({
      kind: "unavailable",
      text: "No.",
      title: "Not available",
    });
    expect(markup).not.toContain("radiogroup");
    expect(markup).not.toContain("<button");
    expect(markup).toContain("No.");
  });
});

describe("the preview a rollback dialog shows", () => {
  const PREVIEW = {
    commandId: "command_one",
    from: "0.4.0",
    inputDigest: "a".repeat(64),
    method: "node.update.rollback.preview",
    node: "here",
    proof: "p".repeat(43),
    revision: "2",
    validUntil: "2026-11-24T15:10:00.000Z",
  } as const;

  it.each([
    ["review", { preview: PREVIEW, step: "review" }],
    ["confirming", { preview: PREVIEW, step: "confirming" }],
  ] as const)("is open at the %s step", (_step, flow: RollbackFlow) => {
    expect(previewOf(flow)).toBe(PREVIEW);
  });

  it.each([
    ["idle", { step: "idle" }],
    ["previewing", { step: "previewing" }],
    ["failed", { step: "failed", text: "No." }],
  ] as const)("is shut at the %s step", (_step, flow: RollbackFlow) => {
    expect(previewOf(flow)).toBeUndefined();
  });
});
