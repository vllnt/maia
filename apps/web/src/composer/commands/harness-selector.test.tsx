import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { CHANGE_HINT, HarnessSelector } from "./harness-selector";

const OPTIONS = [
  { id: "codex", label: "Codex" },
  { id: "pi", label: "Pi" },
];

describe("the harness selector", () => {
  it("draws nothing when the data supplies nothing", () => {
    expect(
      renderToStaticMarkup(<HarnessSelector choice={{}} options={[]} />),
    ).toBe("");
  });

  it("lists only the harnesses the Node found, in a field that cannot change", () => {
    const markup = renderToStaticMarkup(
      <HarnessSelector choice={{ harness: OPTIONS[1] }} options={OPTIONS} />,
    );
    expect(markup).toContain('aria-label="Harness"');
    expect(markup).toMatch(/<select[^>]*disabled/u);
    // React writes the hint's apostrophe as an entity inside the attribute.
    expect(markup).toContain(
      `title="${CHANGE_HINT.replaceAll("'", "&#x27;")}"`,
    );
    expect(markup.match(/<option/gu)).toHaveLength(2);
    expect(markup).toMatch(/<option[^>]*value="pi"[^>]*>Pi<\/option>/u);
  });

  it("adds the harness the Session runs on when the Node did not list it", () => {
    const markup = renderToStaticMarkup(
      <HarnessSelector
        choice={{ harness: { id: "codex-cli", label: "codex-cli" } }}
        options={OPTIONS}
      />,
    );
    expect(markup.match(/<option/gu)).toHaveLength(3);
    expect(markup).toContain(">codex-cli</option>");
  });

  it("shows the model and effort as text, only when the record carries them", () => {
    const some = renderToStaticMarkup(
      <HarnessSelector choice={{ model: "opus" }} options={[]} />,
    );
    expect(some).toContain('data-field="model"');
    expect(some).not.toContain('data-field="effort"');
    expect(some).not.toContain("<select");
    const both = renderToStaticMarkup(
      <HarnessSelector
        choice={{ effort: "high", model: "opus" }}
        options={[]}
      />,
    );
    expect(both).toContain('data-field="effort"');
  });
});
