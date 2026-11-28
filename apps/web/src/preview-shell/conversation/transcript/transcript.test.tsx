import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { overflows } from "./browser";
import { Transcript } from "./transcript";

describe("Transcript", () => {
  it("takes no tab stop before its turns overflow", () => {
    const markup = renderToStaticMarkup(
      <Transcript messages={[]} turn={{ kind: "idle" }} />,
    );
    expect(markup).toContain('aria-label="Conversation"');
    expect(markup).not.toContain("tabindex");
  });

  it("counts a scroll box as overflowing once it holds more than it shows", () => {
    expect(overflows({ clientHeight: 400, scrollHeight: 400 })).toBe(false);
    expect(overflows({ clientHeight: 400, scrollHeight: 401 })).toBe(false);
    expect(overflows({ clientHeight: 400, scrollHeight: 640 })).toBe(true);
  });
});
