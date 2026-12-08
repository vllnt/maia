import { describe, expect, it } from "vitest";

import { choiceFor, isPreviewView, previewsAsHtml } from "./views";

describe("choiceFor", () => {
  const opened = { html: "<p>a</p>", view: "rendered" } as const;

  it("keeps a person's choice for the HTML they made it on", () => {
    expect(choiceFor(opened, "<p>a</p>")).toBe(opened);
    expect(
      choiceFor({ html: "<p>a</p>", view: "source" }, "<p>a</p>").view,
    ).toBe("source");
  });

  it("shows the source again when the HTML changes after it was opened", () => {
    expect(choiceFor(opened, "<p>b</p>")).toEqual({
      html: "<p>b</p>",
      view: "source",
    });
  });

  it("does not run the earlier HTML again when it comes back", () => {
    expect(choiceFor(choiceFor(opened, "<p>b</p>"), "<p>a</p>").view).toBe(
      "source",
    );
  });
});

describe("previewsAsHtml", () => {
  it("previews a fence that says html", () => {
    expect(previewsAsHtml("html", "<p>hi</p>")).toBe(true);
    expect(previewsAsHtml("HTML", "<p>hi</p>")).toBe(true);
  });

  it("previews a fence that names HTML less plainly", () => {
    expect(
      ["htm", "xhtml", "html5"].map((word) =>
        previewsAsHtml(word, "<p>hi</p>"),
      ),
    ).toEqual([true, true, true]);
  });

  it("previews an unlabelled block that is a whole document", () => {
    expect(previewsAsHtml(undefined, "<!DOCTYPE html>\n<p>hi</p>")).toBe(true);
    expect(
      previewsAsHtml(undefined, "\n  <html lang='en'><body></body></html>"),
    ).toBe(true);
  });

  it("previews nothing else", () => {
    expect(previewsAsHtml(undefined, "<p>a fragment</p>")).toBe(false);
    expect(previewsAsHtml(undefined, "<htmlish>")).toBe(false);
    expect(previewsAsHtml("tsx", "<!doctype html>")).toBe(false);
    expect(previewsAsHtml("xml", "<html></html>")).toBe(false);
    expect(previewsAsHtml('html"><img', "<p>hi</p>")).toBe(false);
    expect(previewsAsHtml("svg", "<svg></svg>")).toBe(false);
  });
});

describe("isPreviewView", () => {
  it("knows the two faces and no other word", () => {
    expect(isPreviewView("rendered")).toBe(true);
    expect(isPreviewView("source")).toBe(true);
    expect(isPreviewView("")).toBe(false);
    expect(isPreviewView("preview")).toBe(false);
  });
});
