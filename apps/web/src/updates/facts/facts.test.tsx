import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { AvailableDisplay, RecordedNode } from "../../updater";

import { APPLY_NOTE, Available } from "./available";
import { State } from "./state";
import { Version } from "./version";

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
