import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SessionMarks } from "./session-marks";

const markup = (session: Parameters<typeof SessionMarks>[0]["session"]) =>
  renderToStaticMarkup(<SessionMarks session={session} />);

describe("a listed Session's marks", () => {
  it("name an open goal in its hover and for a screen reader, with its state unless active", () => {
    const html = markup({ goal: { state: "active", text: "Ship it." } });
    expect(html).toContain('aria-label="Goal: Ship it."');
    expect(html).toContain('title="Goal: Ship it."');
    expect(markup({ goal: { state: "blocked", text: "Ship it." } })).toContain(
      'aria-label="Goal (blocked): Ship it."',
    );
  });

  it("count the working sub-agents in words", () => {
    expect(markup({ runningChildren: 2 })).toContain(
      'aria-label="2 sub-agents working"',
    );
    expect(markup({ runningChildren: 1 })).toContain(
      'aria-label="1 sub-agent working"',
    );
  });

  it("show nothing for a Session with neither", () => {
    expect(markup({})).toBe("");
  });
});
