import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { RecordedNode, RollbackFlow } from "../updater";

import { Available, AVAILABLE_NOTE } from "./available";
import { failureText, failureTitle, UpdatesBody } from "./body";
import { Policy, POLICY_NOTE } from "./policy";
import { Restarting, RESTARTING_TITLE } from "./restarting";
import { previewOf } from "./rollback-dialog";
import { State } from "./state";
import { Version } from "./version";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const node = (fields: Partial<RecordedNode> = {}): RecordedNode => ({
  name: "here",
  paused: false,
  state: "recorded",
  ...fields,
});

describe("the Available part", () => {
  const markup = renderToStaticMarkup(<Available />);

  it("says the check arrives in a later version", () => {
    expect(markup).toContain(AVAILABLE_NOTE);
    expect(AVAILABLE_NOTE).toBe("Update check arrives in a later version.");
  });

  it("shows no button, no link and no number: it has no data", () => {
    expect(markup).not.toMatch(/<(button|a|input)\b/u);
    expect(markup.replaceAll(/<[^>]*>/gu, "")).not.toMatch(/\d/u);
  });
});

describe("the Policy part", () => {
  const markup = renderToStaticMarkup(<Policy />);

  it("shows automatic, notify and manual, disabled, with the note", () => {
    expect(markup).toContain('aria-disabled="true"');
    ["Automatic", "Notify", "Manual"].forEach((choice) => {
      expect(markup).toContain(`>${choice}</button>`);
    });
    expect(markup).toContain(POLICY_NOTE);
  });

  it("selects no value: the Node returned none", () => {
    expect(markup).not.toContain('aria-checked="true"');
    expect(markup).not.toContain('aria-pressed="true"');
    expect(markup).not.toContain('data-state="on"');
  });
});

describe("the Version part", () => {
  it("shows the version and when the updater reached the Node", () => {
    const markup = renderToStaticMarkup(
      <Version
        node={node({ reachedAt: "2026-11-24T10:05:30.000Z", version: "0.4.0" })}
      />,
    );
    expect(markup).toContain(">0.4.0</dd>");
    expect(markup).toContain(">2026-11-24 10:05 UTC</time>");
    expect(markup).toContain('dateTime="2026-11-24T10:05:30.000Z"');
  });

  it("names no channel and no time the record lacks", () => {
    const markup = renderToStaticMarkup(<Version node={node()} />);
    expect(markup).toContain(">Not recorded</dd>");
    expect(markup).not.toContain("<time");
    expect(markup).not.toMatch(/channel/iu);
  });
});

describe("the State part", () => {
  it("shows the state's label and the Node's words for it", () => {
    const markup = renderToStaticMarkup(
      <State record={node({ repair: "The swap failed." })} />,
    );
    expect(markup).toContain('data-kind="repair"');
    expect(markup).toContain("Repair open");
    expect(markup).toContain("The swap failed.");
  });

  it("shows a pause with its reason", () => {
    const markup = renderToStaticMarkup(
      <State record={node({ paused: true, pauseReason: "release freeze" })} />,
    );
    expect(markup).toContain('data-kind="paused"');
    expect(markup).toContain("release freeze");
  });

  it("shows an unknown state with its reason", () => {
    const markup = renderToStaticMarkup(
      <State record={{ reason: "Two records match.", state: "unknown" }} />,
    );
    expect(markup).toContain('data-kind="unknown"');
    expect(markup).toContain("Two records match.");
  });
});

describe("the page body", () => {
  const body = (view: Parameters<typeof UpdatesBody>[0]["view"]) =>
    renderToStaticMarkup(<UpdatesBody onChanged={ignore} view={view} />);

  it("says Node restarting, as a status and not an error, while the Node does not answer", () => {
    const markup = body({ status: "restarting" });
    expect(markup).toContain(RESTARTING_TITLE);
    expect(markup).toContain('role="status"');
    expect(markup).not.toContain('role="alert"');
    expect(renderToStaticMarkup(<Restarting />)).toContain("Node restarting");
  });

  it("marks the page busy while it loads", () => {
    expect(body({ status: "loading" })).toContain('aria-busy="true"');
  });

  it("shows a refusal of the session in the Node's words, as an alert", () => {
    const markup = body({
      failure: { kind: "denied", text: "The reader role may not do this." },
      status: "failed",
    });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Updates are not available to this session");
    expect(markup).toContain("The reader role may not do this.");
  });

  it("shows the plain failure after the retries ran out", () => {
    const markup = body({ failure: { kind: "unreachable" }, status: "failed" });
    expect(markup).toContain(failureText({ kind: "unreachable" }));
    expect(failureTitle({ kind: "unreachable" })).toBe(
      "Updates are not available",
    );
    expect(markup).not.toContain(RESTARTING_TITLE);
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
