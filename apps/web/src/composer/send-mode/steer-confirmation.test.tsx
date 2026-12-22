import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { STEER_PATH_WARNING } from "../commands";

import { SteerConfirmation } from "./steer-confirmation";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const panel = (path: "interrupt-restart" | "native", busy = false) =>
  renderToStaticMarkup(
    <SteerConfirmation
      busy={busy}
      onCancel={ignore}
      onConfirm={ignore}
      path={path}
    />,
  );

describe("the steer confirmation", () => {
  it.each(["native", "interrupt-restart"] as const)(
    "says what the %s path does before the person confirms",
    (path) => {
      expect(panel(path)).toContain(STEER_PATH_WARNING[path]);
    },
  );

  it("warns that an interrupting steer discards the running turn's work", () => {
    expect(panel("interrupt-restart")).toContain("discards");
  });

  it("has Confirm steer and Cancel, both off while a command runs", () => {
    const markup = panel("native");
    expect(markup).toContain('aria-label="Confirm steer"');
    expect(markup).not.toMatch(/<button[^>]*\sdisabled=""/u);
    expect(
      panel("native", true).match(/<button[^>]*\sdisabled=""/gu),
    ).toHaveLength(2);
  });
});
