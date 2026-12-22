import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ToolStep } from "../step";

import { SettledStep, Step, StepGroup, StepRow } from "./step-row";

const step = (patch: Partial<ToolStep> = {}): ToolStep => ({
  id: "t",
  kind: "tool",
  name: "Bash",
  output: "Bash pnpm test",
  ...patch,
});

const row = (patch: Partial<ToolStep> = {}) =>
  renderToStaticMarkup(<StepRow step={step(patch)} />);

describe("Step", () => {
  it("is a native disclosure whose detail renders only while open", () => {
    const shut = renderToStaticMarkup(
      <Step detail={<pre>out</pre>} icon={null} label="Ran" target="ls" />,
    );
    expect(shut).toMatch(/^<details><summary [^>]*data-step-row=""/u);
    expect(shut).not.toContain("<pre");
    const held = renderToStaticMarkup(
      <Step detail={<pre>out</pre>} held icon={null} label="Ran" />,
    );
    expect(held).toMatch(/^<details open="">/u);
    expect(held).toContain("<pre>out</pre>");
  });
});

describe("StepRow", () => {
  it("shows one quiet line with a verb and target, no box, pill or raw name", () => {
    const html = row({ name: "mcp__vault__secret_request", output: "x" });
    expect(html).toContain('data-step-row=""');
    expect(html).toContain("Secret request");
    expect(html).toContain(">vault<");
    expect(html).not.toMatch(/>mcp__/u);
    expect(html).not.toMatch(/\bborder\b(?!-l)|shadow|complete/iu);
    expect(html).not.toContain("<pre");
  });

  it("marks a failed call and an unknown one without guessing success", () => {
    expect(row({ outcome: "failed" })).toContain("Ran (failed)");
    expect(row({ outcome: "failed" })).toContain('data-step-outcome="failed"');
    expect(row()).toContain('data-step-outcome="unknown"');
  });

  it("offers each HTML block its output fences as a preview that runs nothing", () => {
    const html = row({
      output:
        "wrote page.html\n```html\n<p>one</p><script>alert(1)</script>\n```",
    });
    expect(html.match(/aria-label="HTML preview"/gu)).toHaveLength(1);
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("<script>");
  });
});

describe("StepGroup", () => {
  const steps = ["a", "b", "c", "d"].map((id) =>
    step({ id, outcome: "succeeded", output: `Bash ls ${id}` }),
  );

  it("folds its steps into one line naming the count and the last step", () => {
    const html = renderToStaticMarkup(<StepGroup steps={steps} />);
    expect(html.match(/data-step-row=""/gu)).toHaveLength(1);
    expect(html).toContain("4 steps");
    expect(html).toContain("Ran ls d");
    expect(html.match(/lucide-chevron-right/gu)).toHaveLength(1);
  });

  it("opens itself and the step a link names, with each step's own line in place", () => {
    const html = renderToStaticMarkup(<StepGroup shown="c" steps={steps} />);
    expect(html.match(/data-step-row=""/gu)).toHaveLength(5);
    expect(html.match(/data-step-detail=""/gu)).toHaveLength(1);
    expect(html).toMatch(/<pre[^>]*data-step-detail="">Bash\nBash ls c</u);
  });

  it("marks a find's hit on a later step as current, and that step alone", () => {
    const html = renderToStaticMarkup(
      <StepGroup
        find={{
          hit: {
            after: "",
            before: "Bash ls ",
            match: "c",
            messageIndex: 2,
            start: 8,
          },
          query: "ls",
        }}
        shown="c"
        steps={steps}
      />,
    );
    expect(html.match(/data-find-current=""/gu)).toHaveLength(1);
    expect(html).toMatch(
      /data-find-current=""><div data-step-outcome="succeeded"><details open="">.*Bash ls c/su,
    );
  });
});

describe("SettledStep", () => {
  it("keeps how the request ended, who decided, when and its headline on one line", () => {
    const html = renderToStaticMarkup(
      <SettledStep
        approval={{
          at: "2026-12-07T10:42:00.000Z",
          by: "You",
          outcome: "declined",
          reason: "Push to a branch first.",
          summary: 'Bash on Bash\n{\n  "command": "git push"\n}',
        }}
      />,
    );
    expect(html).toContain('data-approval-outcome="declined"');
    expect(html).toContain("Declined by You");
    expect(html).toContain('dateTime="2026-12-07T10:42:00.000Z"');
    expect(html).toContain(">Bash<");
    expect(html).not.toMatch(/(\S+) on \1\b/u);
    expect(html).not.toContain("Feedback");
  });
});
