import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type {
  AvailableDisplay,
  PolicyDisplay,
  RecordedNode,
  RollbackFlow,
} from "../updater";

import { APPLY_NOTE, Available } from "./available";
import { failureText, failureTitle, UpdatesBody } from "./body";
import { PolicyControl } from "./policy";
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

const CHECKED = {
  dateTime: "2026-11-25T06:00:00.000Z",
  key: "checked",
  label: "Checked",
  value: "2026-11-25 06:00 UTC",
} as const;

const availableMarkup = (display: AvailableDisplay) =>
  renderToStaticMarkup(<Available display={display} />);

describe("the Available part", () => {
  it("names a release to install and says the page cannot install it yet, with no button", () => {
    const markup = availableMarkup({
      facts: [{ key: "release", label: "Release", value: "0.5.0" }, CHECKED],
      kind: "ready",
      release: "available",
    });
    expect(markup).toContain('data-testid="release">0.5.0</dd>');
    expect(markup).toContain(
      '<time dateTime="2026-11-25T06:00:00.000Z">2026-11-25 06:00 UTC</time>',
    );
    expect(markup).toContain(APPLY_NOTE);
    expect(markup).not.toMatch(/<(button|a|input)\b/u);
  });

  it("says Up to date quietly, with no note about installing", () => {
    const markup = availableMarkup({
      facts: [
        { key: "release", label: "Release", value: "Up to date" },
        { key: "checked", label: "Checked", value: "Not checked yet" },
      ],
      kind: "ready",
      release: "up-to-date",
    });
    expect(markup).toContain(">Up to date</dd>");
    expect(markup).toContain(">Not checked yet</dd>");
    expect(markup).not.toContain(APPLY_NOTE);
    expect(markup).not.toContain("<time");
  });

  it("shows a refused check in the Node's words and no value", () => {
    const markup = availableMarkup({
      kind: "unavailable",
      text: "The reader role may not do this.",
      title: "Not available to this session",
    });
    expect(markup).toContain("Not available to this session");
    expect(markup).toContain("The reader role may not do this.");
    expect(markup).not.toContain("<dd");
  });
});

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

describe("the Version part", () => {
  it("shows the version and when the updater reached the Node, then the check's channel and running version", () => {
    const markup = renderToStaticMarkup(
      <Version
        facts={[
          { key: "channel", label: "Channel", value: "canary" },
          { key: "running", label: "Running", value: "0.4.0" },
        ]}
        node={node({ reachedAt: "2026-11-24T10:05:30.000Z", version: "0.4.0" })}
      />,
    );
    expect(markup).toContain('data-testid="version">0.4.0</dd>');
    expect(markup).toContain(">2026-11-24 10:05 UTC</time>");
    expect(markup).toContain('dateTime="2026-11-24T10:05:30.000Z"');
    expect(markup).toContain('data-testid="channel">canary</dd>');
    expect(markup).toContain('data-testid="running">0.4.0</dd>');
  });

  it("names no channel and no time the Node did not give", () => {
    const markup = renderToStaticMarkup(<Version facts={[]} node={node()} />);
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
