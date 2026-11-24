import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SendControls } from "./send-controls";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const controls = (props: {
  blocked?: boolean;
  mode?: "queue" | "steer";
  running?: boolean;
}) =>
  renderToStaticMarkup(
    <SendControls
      blocked={props.blocked ?? false}
      mode={props.mode ?? "queue"}
      onMode={ignore}
      onSubmit={ignore}
      running={props.running ?? false}
    />,
  );

describe("the send controls", () => {
  it("has a bordered Send button and no Queue or Steer toggle while no turn runs", () => {
    const markup = controls({});
    expect(markup).toContain(">Send</button>");
    expect(markup).toContain("border");
    expect(markup).not.toContain("How a message reaches the running turn");
  });

  it("offers the quiet Queue and Steer toggle while a turn runs, and says Steer on the button in steer mode", () => {
    const markup = controls({ mode: "steer", running: true });
    expect(markup).toContain(
      'aria-label="How a message reaches the running turn"',
    );
    expect(markup).toContain(">Queue</button>");
    expect(markup).toContain(">Steer</button>");
  });

  it("turns the button off when a press would do nothing", () => {
    expect(controls({ blocked: true })).toMatch(
      /<button[^>]*\sdisabled=""[^>]*>Send<\/button>/u,
    );
    expect(controls({})).not.toMatch(/<button[^>]*\sdisabled=""/u);
  });
});
