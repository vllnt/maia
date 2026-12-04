import { describe, expect, it } from "vitest";

import type { ReadFiles } from "../../frame";

import { type HeldFiles, NO_FILES } from "./admit";
import { attachOf, type ConversationAttachments } from "./use-attachments";

const READY: HeldFiles = {
  ...NO_FILES,
  policy: {
    accepted: true,
    maxBytes: 4096,
    mediaTypes: ["image/png", "image/webp"],
    status: "ready",
  },
};

/** A port whose reader answers at once with `read`, and a state holder `update` writes to. */
const harness = (start: HeldFiles, read: ReadFiles) => {
  const state = { held: start, reads: 0 };
  const port: ConversationAttachments = {
    policy: (onPolicy) => {
      onPolicy({ status: "failed", text: "Not asked in this test." });
    },
    read: (_files, onRead) => {
      state.reads += 1;
      onRead(read);
    },
  };
  const update = (next: ((current: HeldFiles) => HeldFiles) | HeldFiles) => {
    state.held = typeof next === "function" ? next(state.held) : next;
  };
  return { port, state, update };
};

const PNG = new File([new Uint8Array([1])], "a.png", { type: "image/png" });

describe("the composer's attach", () => {
  it("reads picked files and shows each as a chip, then removes one", () => {
    const { port, state, update } = harness(READY, {
      files: [
        {
          byteLength: 2048,
          data: "AAAA",
          mediaType: "image/png",
          name: "a.png",
        },
      ],
      unreadable: [],
    });
    attachOf(state.held, port, update).onAdd([PNG]);
    const attach = attachOf(state.held, port, update);
    expect(attach.accept).toBe("image/png,image/webp");
    expect(attach.chips).toStrictEqual([
      { id: "file-1", name: "a.png", size: "2 KB" },
    ]);
    attach.onRemove("file-1");
    expect(attachOf(state.held, port, update).chips).toStrictEqual([]);
  });

  it("reads nothing while the + is off and says why", () => {
    const { port, state, update } = harness(
      {
        ...NO_FILES,
        policy: {
          accepted: false,
          maxBytes: 1,
          mediaTypes: ["image/png"],
          status: "ready",
        },
      },
      { files: [], unreadable: [] },
    );
    const attach = attachOf(state.held, port, update);
    expect(attach.off).toBe("This Session's agent does not take files.");
    attach.onAdd([PNG]);
    expect(state.reads).toBe(0);
    expect(attachOf(state.held, port, update).problem).toBe(
      "This Session's agent does not take files.",
    );
  });
});
