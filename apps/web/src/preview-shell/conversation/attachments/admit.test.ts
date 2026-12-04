import { MAX_TURN_ATTACHMENT_NAME_LENGTH } from "@maiaos/protocol";
import { describe, expect, it } from "vitest";

import type { AttachmentUpload } from "../../frame";

import {
  addRead,
  admit,
  type HeldFiles,
  NO_FILES,
  offReason,
  typesText,
  withPolicy,
} from "./admit";

const READY: HeldFiles = {
  ...NO_FILES,
  policy: {
    accepted: true,
    maxBytes: 1000,
    mediaTypes: ["image/png", "image/jpeg"],
    status: "ready",
  },
};

const file = (
  name: string,
  byteLength = 100,
  mediaType = "image/png",
): AttachmentUpload => ({ byteLength, data: "AAAA", mediaType, name });

describe("attachments a message carries", () => {
  it("keeps files that fit and gives each an id", () => {
    const held = admit(READY, {
      files: [file("a.png"), file("b.png")],
      unreadable: [],
    });
    expect(held.files.map(({ id, name }) => [id, name])).toStrictEqual([
      ["file-1", "a.png"],
      ["file-2", "b.png"],
    ]);
    expect(held.problem).toBeUndefined();
  });

  it("leaves out a type the Session does not take and says which types it does", () => {
    const held = admit(READY, {
      files: [file("notes.pdf", 10, "application/pdf"), file("a.png")],
      unreadable: [],
    });
    expect(held.files.map(({ name }) => name)).toStrictEqual(["a.png"]);
    expect(held.problem).toBe(
      '"notes.pdf" is not a file this Session takes. It takes PNG and JPEG images.',
    );
  });

  it("stops at four files and at the size cap", () => {
    const five = admit(READY, {
      files: ["1", "2", "3", "4", "5"].map((n) => file(`${n}.png`, 10)),
      unreadable: [],
    });
    expect(five.files).toHaveLength(4);
    expect(five.problem).toBe(
      "A message takes at most 4 files. Remove one to add another.",
    );
    const big = admit(READY, {
      files: [file("a.png", 600), file("b.png", 600)],
      unreadable: [],
    });
    expect(big.files.map(({ name }) => name)).toStrictEqual(["a.png"]);
    expect(big.problem).toBe(
      '"b.png" would bring this message to 2 KB. A message takes at most 1000 bytes of files.',
    );
  });

  it("leaves out a name the Node would refuse and says why", () => {
    const long = `${"a".repeat(MAX_TURN_ATTACHMENT_NAME_LENGTH - 3)}png`;
    const tooLong = `a${long}`;
    const held = admit(READY, {
      files: [file(tooLong), file("a\u0007.png"), file(".."), file(long)],
      unreadable: [],
    });
    expect(held.files.map(({ name }) => name)).toStrictEqual([long]);
    expect(held.problem).toBe(
      `"${tooLong}" has a name longer than ${String(MAX_TURN_ATTACHMENT_NAME_LENGTH)} characters. Rename it, then add it again.`,
    );
    expect(
      admit(READY, { files: [file("a\u0007.png")], unreadable: [] }).problem,
    ).toBe(
      '"a\u0007.png" has a name a message cannot carry: no path separator or control character. Rename it, then add it again.',
    );
  });

  it("names a file the browser could not read", () => {
    expect(admit(READY, { files: [], unreadable: ["x.png"] }).problem).toBe(
      'Could not read "x.png". Pick it again.',
    );
  });

  it("says why the + is off", () => {
    expect(offReason()).toBe("Checking which files this Session takes…");
    expect(offReason({ status: "failed", text: "No answer." })).toBe(
      "No answer.",
    );
    expect(
      offReason({
        accepted: false,
        maxBytes: 1,
        mediaTypes: ["image/png"],
        status: "ready",
      }),
    ).toBe("This Session's agent does not take files.");
    expect(offReason(READY.policy)).toBeUndefined();
    expect(
      admit({ ...NO_FILES }, { files: [file("a.png")], unreadable: [] }).files,
    ).toHaveLength(0);
  });

  it("lists types in a sentence", () => {
    expect(
      typesText(["image/png", "image/jpeg", "image/gif", "image/webp"]),
    ).toBe("PNG, JPEG, GIF and WebP");
    expect(typesText(["image/png"])).toBe("PNG");
  });

  it("holds files added before the policy arrives and judges them when it does", () => {
    const early = addRead(
      addRead(NO_FILES, { files: [file("a.png")], unreadable: [] }),
      { files: [file("b.pdf", 10, "application/pdf")], unreadable: [] },
    );
    expect(early.files).toStrictEqual([]);
    const policy = READY.policy;
    if (policy === undefined) throw new Error("READY has a policy.");
    const answered = withPolicy(early, policy);
    expect(answered.files.map(({ name }) => name)).toStrictEqual(["a.png"]);
    expect(answered.problem).toBe(
      '"b.pdf" is not a file this Session takes. It takes PNG and JPEG images.',
    );
    expect(answered.waiting).toBeUndefined();
  });
});
