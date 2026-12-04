import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { readFiles } from "./read";

const PNG_HEAD = [137, 80, 78, 71, 13, 10, 26, 10];

describe("reading picked files", () => {
  it("encodes the bytes and takes the type the bytes show over the claimed one", async () => {
    const renamed = new File([new Uint8Array(PNG_HEAD)], "shot.txt", {
      type: "text/plain",
    });
    const pdf = new File([new Uint8Array([37, 80, 68, 70])], "a.pdf", {
      type: "application/pdf",
    });
    const read = await Effect.runPromise(readFiles([renamed, pdf]));
    expect(read.unreadable).toStrictEqual([]);
    expect(read.files).toStrictEqual([
      {
        byteLength: 8,
        data: "iVBORw0KGgo=",
        mediaType: "image/png",
        name: "shot.txt",
      },
      {
        byteLength: 4,
        data: "JVBERg==",
        mediaType: "application/pdf",
        name: "a.pdf",
      },
    ]);
  });
});
