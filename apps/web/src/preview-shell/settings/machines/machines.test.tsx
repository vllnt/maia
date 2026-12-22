import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SETTINGS_MACHINES as MACHINES } from "../../testing/settings-machines";

import type { FlowControls, FlowState } from "./fleet-health";
import { MachineDetail } from "./fleet-health";
import { HostIdentity, ResourceMeters } from "./fleet-health";
import { MachinesSection } from "./fleet-health";
import { MachinesWidget } from "./fleet-health";
import { MeterBar } from "./model";

const NOW = Date.parse("2026-11-25T22:00:00Z");

const controls = (state: FlowState): FlowControls => ({
  onAsk: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  state,
});

const detailOf = (
  id: string,
  extra: Partial<Parameters<typeof MachineDetail>[0]> = {},
): string => {
  const machine = MACHINES.find((entry) => entry.id === id);
  if (machine === undefined) throw new Error(`No machine ${id}.`);
  return renderToStaticMarkup(
    <MachineDetail machine={machine} now={NOW} {...extra} />,
  );
};

describe("MachinesSection", () => {
  const markup = renderToStaticMarkup(
    <MachinesSection
      add={<p>ADD</p>}
      machines={MACHINES}
      nodeVersion="0.1.0-canary.70"
    />,
  );

  it("lists every machine with its page link and this machine's live readings", () => {
    expect(markup).toContain('href="/preview/settings/machines/this_machine"');
    expect(markup).toContain('href="/preview/settings/machines/build-box"');
    expect(markup).toContain("CPU 0.42 load/core, RAM 85%, Disk 38%");
    expect(markup).toContain("CPU unknown, RAM unknown, Disk unknown");
    expect(markup).toContain("ADD");
  });

  it("shows the Node's words when it would not list the other machines", () => {
    const failed = renderToStaticMarkup(
      <MachinesSection
        add={null}
        failed="The Node did not list them."
        machines={MACHINES.slice(0, 1)}
      />,
    );
    expect(failed).toContain("The Node did not list them.");
  });
});

describe("MachineDetail", () => {
  it("shows this machine's meters, Sessions and executors", () => {
    const markup = detailOf("this_machine");
    expect(markup).toContain('role="meter"');
    expect(markup).toContain("Read now");
    expect(markup).toContain("Fix the flaky export test");
    expect(markup).toContain("Found · Signed in");
    expect(markup).toContain("Home can&#x27;t remove itself");
  });

  it("says what another machine does not report yet instead of figures, without operation names", () => {
    const markup = detailOf("build-box");
    expect(markup).not.toContain('role="meter"');
    expect(markup).toContain("unknown");
    expect(markup).toContain("relay a request to another machine");
    expect(markup).toContain("CPU and memory per Session");
    expect(markup).not.toContain("node.host.watch");
  });

  it("has an Open ports section that says why it is empty", () => {
    const markup = detailOf("build-box");
    expect(markup).toContain("Open ports");
    expect(markup).toContain("ports apps listen on");
  });

  it("offers Update now only with its flow, and Remove as a CLI line until the Node allows it", () => {
    const closed = detailOf("build-box");
    expect(closed).not.toContain("Update now");
    expect(closed).toContain("maia node remove build-box");
    const open = detailOf("build-box", {
      update: controls({
        step: "done",
        text: "Requested: build-box. Receipt r1.",
      }),
    });
    expect(open).toContain("Update now");
    expect(open).toContain("Requested: build-box. Receipt r1.");
    expect(open).toContain("maia node remove build-box");
    expect(open).not.toContain("node.remote.remove.preview/confirm");
  });

  it("shows a refusal in the Node's words", () => {
    const markup = detailOf("build-box", {
      update: controls({
        step: "failed",
        text: "Already on the newest release.",
      }),
    });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain("Already on the newest release.");
  });
});

describe("MachinesWidget", () => {
  it("lists the installed machines and the readings each Node reported", () => {
    const markup = renderToStaticMarkup(<MachinesWidget machines={MACHINES} />);
    expect(markup).toContain("This machine");
    expect(markup).toContain("build-box · ci");
    expect(markup).not.toContain("old-box");
    expect(markup).toContain("CPU 0.42 load/core");
    expect(markup).toContain("CPU unknown, RAM unknown, Disk unknown");
  });
});

describe("setting CLIs up from a machine's page", () => {
  it("leads this machine to CLIs and accounts, where its CLIs install and sign in", () => {
    expect(detailOf("this_machine")).toContain('href="/preview/settings/clis"');
  });

  it("names the command to run on another machine, which the Node does not set up from here", () => {
    const html = detailOf("build-box");
    expect(html).not.toContain('href="/preview/settings/clis"');
    expect(html).toContain(
      "maia connection install &lt;claude-code|codex-cli&gt; &amp;&amp; maia login",
    );
  });
});

describe("meter graphics", () => {
  it("leaves the server empty until the browser knows visibility", () => {
    expect(renderToStaticMarkup(<ResourceMeters />)).toBe("");
  });

  it("renders distinct machine name paired with compact mono id, or id when unnamed", () => {
    const named = renderToStaticMarkup(
      <HostIdentity id="node-1" name="Build machine" />,
    );
    expect(named).toContain("Build machine");
    expect(named).toContain("node-1");
    expect(named).toContain("font-mono");
    expect(named).not.toContain("resources");
    const unnamed = renderToStaticMarkup(<HostIdentity id="runner-2" />);
    expect(unnamed).toContain("runner-2");
    expect(unnamed).toContain("font-mono");
  });

  it("names the combined share and keeps positive segments visible even when rounded to zero", () => {
    const markup = renderToStaticMarkup(
      <MeterBar
        figure="41% used"
        label="Context"
        percent={41}
        segments={[
          { className: "bg-current", label: "Messages", percent: 41 },
          { className: "tiny", label: "Tools", percent: 0, tokens: 1 },
          { className: "empty", label: "Other", percent: 0, tokens: 0 },
        ]}
      />,
    );
    expect(markup).toContain('role="meter"');
    expect(markup).toContain('aria-valuenow="41"');
    expect(markup).toContain('aria-valuetext="41% used"');
    expect(markup).toContain('aria-label="Context"');
    expect(markup).toContain('style="width:41%"');
    expect(markup).toContain("min-w-[2px] tiny");
    expect(markup).not.toContain("empty");
  });
});
