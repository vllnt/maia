import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { CommandCall } from "../command/index.js";

import type { PreviewConfirmRun } from "./preview.js";
import {
  type PreviewConfirmHandle,
  usePreviewConfirm,
} from "./use-preview-confirm.js";

type Preview = { readonly inputDigest: string };

const rendered = (run: PreviewConfirmRun<string, Preview, string>) => {
  const held: { handle?: PreviewConfirmHandle<string, Preview, string> } = {};
  const Probe = () => {
    held.handle = usePreviewConfirm(run);
    return <p>{held.handle.state.status}</p>;
  };
  const html = renderToStaticMarkup(<Probe />);
  return { handle: held.handle, html };
};

const recording = () => {
  const sent: { call: CommandCall; stage: string }[] = [];
  const run: PreviewConfirmRun<string, Preview, string> = {
    confirm: (_input, _preview, call) => {
      sent.push({ call, stage: "confirm" });
      return Promise.resolve("receipt");
    },
    preview: (_input, call) => {
      sent.push({ call, stage: "preview" });
      return Promise.resolve({ inputDigest: "digest_one" });
    },
  };
  return { run, sent };
};

describe("the preview-then-confirm hook", () => {
  it("starts idle", () => {
    expect(rendered(recording().run).html).toBe("<p>idle</p>");
  });

  it("asks for one preview per start, and ignores a start while it is in flight", async () => {
    const { run, sent } = recording();
    const { handle } = rendered(run);
    handle?.start("first");
    handle?.start("second");
    await vi.waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.stage).toBe("preview");
    expect(sent[0]?.call.commandId).toMatch(/^command_[0-9a-f]{32}$/u);
  });

  it("sends no confirmation before a preview is held, and no retry before a failure", () => {
    const { run, sent } = recording();
    const { handle } = rendered(run);
    handle?.confirm();
    handle?.retry();
    expect(sent).toEqual([]);
  });
});
