import { constVoid } from "effect/Function";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  type EditorPort,
  type ShellSource,
  ShellSourceProvider,
} from "../frame";

import { OpenInEditorButton } from "./button";

import { EMPTY_DATA } from "..";

const PORT: EditorPort = { list: constVoid, open: constVoid };

const sourceWith = (editor?: EditorPort): ShellSource => ({
  dataOf: () => EMPTY_DATA,
  ...(editor === undefined ? {} : { editor }),
  now: "2026-12-07T12:00:00.000Z",
  send: () => false,
  stop: constVoid,
});

const markupOf = (source: ShellSource) =>
  renderToStaticMarkup(
    <ShellSourceProvider source={source}>
      <OpenInEditorButton sessionId="session_01" />
    </ShellSourceProvider>,
  );

describe("Open in editor in a Session's header", () => {
  it("offers the button and the editor picker where the page can open an editor", () => {
    const markup = markupOf(sourceWith(PORT));
    expect(markup).toContain('aria-label="Open in editor"');
    expect(markup).toContain("data-open-in-editor");
    expect(markup).toContain('aria-label="Choose an editor"');
  });

  it("shows nothing where the page cannot open an editor", () => {
    expect(markupOf(sourceWith())).toBe("");
  });
});
