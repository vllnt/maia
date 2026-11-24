import { TooltipProvider } from "@vllnt/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Field } from "./field";

const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

const field = (props: { disabled?: boolean; placeholder?: string }) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <Field
        disabled={props.disabled ?? false}
        onChange={ignore}
        onSubmit={ignore}
        placeholder={props.placeholder ?? "Ask or start a task..."}
        value=""
      />
    </TooltipProvider>,
  );

describe("the composer field", () => {
  it("is a dashed hairline container with a disabled attach button and the message field", () => {
    const markup = field({});
    expect(markup).toContain("border-dashed border-composer");
    expect(markup).toMatch(/aria-disabled="true"[^>]*aria-label="Attach"/u);
    expect(markup).toContain('aria-label="Message"');
    expect(markup).toContain('placeholder="Ask or start a task..."');
  });

  it("turns the field off when the Session takes no message", () => {
    expect(field({ disabled: true })).toMatch(/<textarea[^>]*\sdisabled=""/u);
    expect(field({})).not.toMatch(/<textarea[^>]*\sdisabled=""/u);
  });
});
