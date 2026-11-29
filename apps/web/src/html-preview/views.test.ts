import { describe, expect, it } from "vitest";

import { isPreviewView, previewViewOf } from "./views";

describe("previewViewOf", () => {
  it("shows the page of a fence that says html", () => {
    expect(previewViewOf("html", "<p>hi</p>")).toBe("rendered");
    expect(previewViewOf("HTML", "<p>hi</p>")).toBe("rendered");
  });

  it("shows the source first of a fence that names HTML less plainly", () => {
    expect(
      ["htm", "xhtml", "html5"].map((word) => previewViewOf(word, "<p>hi</p>")),
    ).toEqual(["source", "source", "source"]);
  });

  it("shows the source first of an unlabelled block that is a whole document", () => {
    expect(previewViewOf(undefined, "<!DOCTYPE html>\n<p>hi</p>")).toBe(
      "source",
    );
    expect(
      previewViewOf(undefined, "\n  <html lang='en'><body></body></html>"),
    ).toBe("source");
  });

  it("previews nothing else", () => {
    expect(previewViewOf(undefined, "<p>a fragment</p>")).toBeUndefined();
    expect(previewViewOf(undefined, "<htmlish>")).toBeUndefined();
    expect(previewViewOf("tsx", "<!doctype html>")).toBeUndefined();
    expect(previewViewOf("xml", "<html></html>")).toBeUndefined();
    expect(previewViewOf('html"><img', "<p>hi</p>")).toBeUndefined();
    expect(previewViewOf("svg", "<svg></svg>")).toBeUndefined();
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
