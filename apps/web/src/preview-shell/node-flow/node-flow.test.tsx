import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { FlowControls, FlowState } from "../skills";

import { FlowButton, FlowOutcome } from "./button";
import { type ChangeFlow, changeSlot } from "./slot";
import { CliOnly } from "./unoffered";

const controls = (state: FlowState): FlowControls => ({
  onAsk: vi.fn(),
  onCancel: vi.fn(),
  onConfirm: vi.fn(),
  state,
});

describe("a change flow's words", () => {
  it("shows the Node's receipt, and its refusal as an alert", () => {
    expect(
      renderToStaticMarkup(
        <FlowOutcome state={{ step: "done", text: "Receipt receipt_one." }} />,
      ),
    ).toContain('role="status"');
    expect(
      renderToStaticMarkup(
        <FlowOutcome state={{ step: "failed", text: "Refused." }} />,
      ),
    ).toContain('role="alert"');
    expect(renderToStaticMarkup(<FlowOutcome state={{ step: "idle" }} />)).toBe(
      "",
    );
  });

  it("folds the Node's own words under a refusal the page says plainer", () => {
    const folded = renderToStaticMarkup(
      <FlowOutcome
        state={{
          detail: "Project p already has 20 routines.",
          step: "failed",
          text: "This Project holds as many Routines as the Node allows.",
        }}
      />,
    );
    expect(folded).toMatch(/<details[^>]*><summary[^>]*>What the Node said/u);
    expect(folded).toContain("Project p already has 20 routines.");
    expect(
      renderToStaticMarkup(
        <FlowOutcome state={{ step: "failed", text: "Refused." }} />,
      ),
    ).not.toContain("<details");
  });

  it("says the Node is being asked while a preview or confirmation runs", () => {
    const markup = renderToStaticMarkup(
      <FlowButton
        controls={controls({ step: "previewing" })}
        label="Disable…"
      />,
    );
    expect(markup).toContain("Asking the Node…");
    expect(markup).toContain("disabled");
  });
});

const live = (): ChangeFlow<string> => ({
  ...controls({ step: "done", text: "Receipt." }),
  ask: vi.fn(),
});

describe("a change slot", () => {
  const slot = changeSlot<string>("No Node here.");
  const Shown = () => {
    const flow = slot.useChange();
    return <p>{flow.state.step}</p>;
  };

  it("uses the live shell's hook under its provider", () => {
    expect(
      renderToStaticMarkup(
        <slot.Provider hook={live}>
          <Shown />
        </slot.Provider>,
      ),
    ).toBe("<p>done</p>");
  });

  it("starts idle outside the live shell, never as changed", () => {
    expect(renderToStaticMarkup(<Shown />)).toBe("<p>idle</p>");
  });
});

describe("a control the browser cannot carry out", () => {
  it("names what is missing and the CLI line", () => {
    const markup = renderToStaticMarkup(
      <CliOnly command="maia agents revise agent_one" missing="Not here." />,
    );
    expect(markup).toContain("Not here.");
    expect(markup).toContain("maia agents revise agent_one");
  });
});
