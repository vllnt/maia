import { describe, expect, it } from "vitest";

import { isPreviewView, previewsAsHtml, shownView } from "./views";

describe("shownView", () => {
  it("keeps a person's choice for the HTML they made it on", () => {
    expect(shownView({ html: "<p>a</p>", view: "rendered" }, "<p>a</p>")).toBe(
      "rendered",
    );
    expect(shownView({ html: "<p>a</p>", view: "source" }, "<p>a</p>")).toBe(
      "source",
    );
  });

  it("shows the source again when the HTML changes after it was opened", () => {
    expect(shownView({ html: "<p>a</p>", view: "rendered" }, "<p>b</p>")).toBe(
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
