import { EXECUTOR_IDS } from "@maiaos/protocol/executor";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ExecutorIcon, executorNameOf } from ".";

const html = (executorId: string, size?: number, decorative?: boolean) =>
  renderToStaticMarkup(
    <ExecutorIcon
      decorative={decorative}
      executorId={executorId}
      size={size}
    />,
  );

describe("ExecutorIcon", () => {
  it("draws the Claude mark in its brand colour and names it", () => {
    const markup = html(EXECUTOR_IDS.claudeCode);
    expect(markup).toContain('aria-label="Claude Code"');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('fill="#D97757"');
    expect(markup).toContain("<path ");
  });

  it("draws the Codex mark in the text colour", () => {
    const markup = html(EXECUTOR_IDS.codex);
    expect(markup).toContain('aria-label="Codex CLI"');
    expect(markup).toContain('fill="currentColor"');
    expect(markup).toContain("text-[oklch(var(--shell-text-primary))]");
  });

  it("draws the Maia mark for Maia Agent, in the text colour", () => {
    const markup = html(EXECUTOR_IDS.maiaAgent);
    expect(markup).toContain('aria-label="Maia Agent"');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('viewBox="0 0 16 16"');
    expect(markup).toContain("text-[oklch(var(--shell-text-primary))]");
    expect(markup).not.toContain("lucide-square-terminal");
    expect(html(EXECUTOR_IDS.maiaAgent, 16, true)).toContain(
      'aria-hidden="true"',
    );
  });

  it.each([
    [EXECUTOR_IDS.pi, "Pi"],
    ["unlisted", "Executor"],
  ])("gives %s a neutral terminal glyph named %s", (executorId, name) => {
    const markup = html(executorId);
    expect(markup).toContain(`aria-label="${name}"`);
    expect(markup).toContain("lucide-square-terminal");
    expect(markup).not.toContain("#D97757");
  });

  it("sizes the icon in px and defaults to 16", () => {
    expect(html(EXECUTOR_IDS.claudeCode, 20)).toContain('width="20"');
    expect(html(EXECUTOR_IDS.codex)).toContain('height="16"');
  });

  it("hides a decorative icon from screen readers", () => {
    const markup = html(EXECUTOR_IDS.claudeCode, 16, true);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).not.toContain("aria-label");
    expect(markup).not.toContain('role="img"');
  });
});

describe("executorNameOf", () => {
  it("names each protocol executor and falls back for an unknown id", () => {
    expect(executorNameOf(EXECUTOR_IDS.claudeCode)).toBe("Claude Code");
    expect(executorNameOf(EXECUTOR_IDS.codex)).toBe("Codex CLI");
    expect(executorNameOf("nothing")).toBe("Executor");
  });
});
