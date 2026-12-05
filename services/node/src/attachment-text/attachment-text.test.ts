import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { attachmentText, attachmentTextReference } from "./attachment-text.js";

const page = new TextEncoder().encode("<p>chart</p>");
const sha256 = createHash("sha256").update(page).digest("hex");

describe("the header a page or drawing travels under", () => {
  it("names the file, its type and its digest, and reads them back", () => {
    const text = attachmentText({
      content: page,
      mediaType: "text/html",
      name: 'q"1.html',
    });
    expect(text).toBe(
      `Attached file "q\\"1.html" (text/html, sha256 ${sha256}):\n<p>chart</p>`,
    );
    expect(attachmentTextReference(text)).toEqual({
      mediaType: "text/html",
      name: 'q"1.html',
      sha256,
    });
  });

  it.each([
    [
      "a name that is not plain",
      `Attached file "../x" (text/html, sha256 ${sha256}):\n<p>`,
    ],
    [
      "a quote that is not JSON",
      `Attached file "a\\q" (text/html, sha256 ${sha256}):\n<p>`,
    ],
    [
      "another type",
      `Attached file "a.pdf" (application/pdf, sha256 ${sha256}):\n%PDF`,
    ],
    ["text with no header", "Attached file a.html\n<p>"],
  ])("names no file for %s", (_case, text) => {
    expect(attachmentTextReference(text)).toBeUndefined();
  });
});
