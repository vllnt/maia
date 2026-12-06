import { describe, expect, it } from "vitest";

import {
  base64ByteLength,
  base64Length,
  detectTurnAttachmentMediaType,
  isTextTurnAttachment,
  MAX_TURN_ATTACHMENT_BYTES,
  TURN_ATTACHMENT_MEDIA_TYPES,
  TURN_ATTACHMENT_SETTINGS,
  type TurnAttachmentLimits,
  turnAttachmentRefusal,
  turnAttachmentSizeRefusal,
} from "./policy.js";

const limits: TurnAttachmentLimits = {
  maxBytes: 1000,
  mediaTypes: ["image/png", "image/jpeg"],
};
const file = (byteLength: number, mediaType = "image/png") => ({
  byteLength,
  mediaType,
  name: "shot.png",
});

describe("turn attachment limits", () => {
  it("admit files within the size cap and the allow-list, and a cap-sized total exactly", () => {
    expect(turnAttachmentRefusal(limits, [file(400), file(600)])).toBe(
      undefined,
    );
    expect(turnAttachmentRefusal(limits, [])).toBe(undefined);
  });

  it("refuse a total one byte over the cap, naming the cap and its setting", () => {
    const refusal = turnAttachmentRefusal(limits, [file(400), file(601)]);
    expect(refusal).toContain("1001 bytes");
    expect(refusal).toContain("at most 1000");
    expect(refusal).toContain(TURN_ATTACHMENT_SETTINGS.maxBytes);
  });

  it("check sizes alone before any type is known", () => {
    expect(turnAttachmentSizeRefusal(limits, [file(400), file(600)])).toBe(
      undefined,
    );
    expect(turnAttachmentSizeRefusal(limits, [{ byteLength: 1001 }])).toContain(
      TURN_ATTACHMENT_SETTINGS.maxBytes,
    );
  });

  it("refuse a disallowed type before it counts any size, naming the type and its setting", () => {
    const refusal = turnAttachmentRefusal(limits, [
      file(5_000_000, "application/x-msdownload"),
    ]);
    expect(refusal).toContain("application/x-msdownload");
    expect(refusal).toContain("image/png, image/jpeg");
    expect(refusal).toContain(TURN_ATTACHMENT_SETTINGS.mediaTypes);
    expect(refusal).not.toContain("bytes");
  });

  it("refuse every type when the allow-list is empty", () => {
    expect(
      turnAttachmentRefusal({ maxBytes: 10, mediaTypes: [] }, [file(1)]),
    ).toContain("no type");
  });
});

const text = (value: string) => new TextEncoder().encode(value);

const bytesOf = (hex: string): Uint8Array =>
  Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));

describe("turn attachment content", () => {
  const prefixes: readonly (readonly [string, string])[] = [
    ["image/png", "89504e470d0a1a0a"],
    ["image/jpeg", "ffd8ffe0"],
    ["image/gif", "474946383961"],
    ["image/gif", "474946383761"],
    ["image/webp", "5249464601020304" + "57454250"],
  ];

  it.each(prefixes)("reads %s from its leading bytes", (mediaType, hex) => {
    expect(detectTurnAttachmentMediaType(bytesOf(hex))).toBe(mediaType);
  });

  it("reads no type from an executable, a RIFF that is not WebP, or nothing", () => {
    expect(TURN_ATTACHMENT_MEDIA_TYPES).toHaveLength(6);
    expect(detectTurnAttachmentMediaType(bytesOf("4d5a9000"))).toBe(undefined);
    expect(
      detectTurnAttachmentMediaType(
        new TextEncoder().encode("RIFF1234WAVEfmt "),
      ),
    ).toBe(undefined);
    expect(detectTurnAttachmentMediaType(new Uint8Array())).toBe(undefined);
  });

  it.each([
    ["text/html", "<!doctype html><title>Chart</title>"],
    ["text/html", "\uFEFF\n  <HTML lang=en><body></body></HTML>"],
    ["text/html", "<div>a fragment</div>"],
    ["text/html", "<!-- a page --><p>text"],
    ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    [
      "image/svg+xml",
      '<?xml version="1.0"?>\n<!-- chart -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x">\n<svg viewBox="0 0 1 1"></svg>',
    ],
  ])("reads %s from UTF-8 text that opens as one", (mediaType, value) => {
    expect(detectTurnAttachmentMediaType(text(value))).toBe(mediaType);
    expect(isTextTurnAttachment(mediaType)).toBe(true);
  });

  it("reads no text type from plain text, other markup or bytes that are not UTF-8", () => {
    expect(detectTurnAttachmentMediaType(text("hello <b>"))).toBe(undefined);
    expect(detectTurnAttachmentMediaType(text("<svgx></svgx>"))).toBe(
      undefined,
    );
    expect(detectTurnAttachmentMediaType(text("<?xml?><feed/>"))).toBe(
      undefined,
    );
    expect(
      detectTurnAttachmentMediaType(
        Uint8Array.from([...text("<html>"), 255, 254]),
      ),
    ).toBe(undefined);
    expect(isTextTurnAttachment("image/png")).toBe(false);
  });

  it("reads a long run of comments in linear time", () => {
    const comments = `<!--${"--><!--".repeat(50_000)}-->`;
    const started = performance.now();
    expect(detectTurnAttachmentMediaType(text(` ${comments}x`))).toBe(
      undefined,
    );
    expect(detectTurnAttachmentMediaType(text(`${comments}<svg/>`))).toBe(
      "image/svg+xml",
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("sizes base64 text both ways", () => {
    expect(base64Length(1)).toBe(4);
    expect(base64Length(3)).toBe(4);
    expect(base64Length(4)).toBe(8);
    expect(base64ByteLength("AA==")).toBe(1);
    expect(base64ByteLength("AAA=")).toBe(2);
    expect(base64ByteLength("AAAA")).toBe(3);
    expect(base64Length(MAX_TURN_ATTACHMENT_BYTES)).toBe(699_052);
  });

  it("sizes a long run of padding inside the text in linear time", () => {
    const started = performance.now();
    expect(base64ByteLength(`${"=".repeat(100_000)}AAAA`)).toBe(75_003);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
