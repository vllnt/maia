import { Effect, Layer, Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  anchoredOf,
  anchorOf,
  copyPermalink,
  followAnchors,
  PageAnchor,
  permalinkOf,
} from "./anchor";
import { Clipboard } from "./clipboard";

const pageOf = (
  href: string,
  hashes: readonly string[],
  revealed: string[] = [],
) =>
  Layer.succeed(PageAnchor, {
    changes: Stream.fromIterable(hashes),
    href: Effect.succeed(href),
    reveal: (id: string) =>
      Effect.sync(() => {
        revealed.push(id);
      }),
  });

describe("permalinkOf", () => {
  it("adds the message's hash to the page", () => {
    expect(permalinkOf("https://node.test/preview/w/a/s/b", "msg-3")).toBe(
      "https://node.test/preview/w/a/s/b#m-msg-3",
    );
  });

  it("replaces a hash the page had and keeps its query", () => {
    expect(
      permalinkOf("https://node.test/p?panel=files#m-msg-1", "msg-2"),
    ).toBe("https://node.test/p?panel=files#m-msg-2");
  });
});

describe("anchoredOf", () => {
  it("reads a message's element id from the hash", () => {
    expect(anchoredOf("#m-msg-2")).toBe(anchorOf("msg-2"));
  });

  it("ignores a hash for another part of the page or an empty one", () => {
    expect(anchoredOf("#code=abc")).toBeUndefined();
    expect(anchoredOf("#m-")).toBeUndefined();
    expect(anchoredOf("")).toBeUndefined();
  });
});

describe("copyPermalink", () => {
  it("copies the page's link to the message", async () => {
    const written: string[] = [];
    await Effect.runPromise(
      copyPermalink("msg-4").pipe(
        Effect.provide(
          Layer.merge(
            pageOf("https://node.test/s/1#old", []),
            Layer.succeed(Clipboard, {
              write: (text: string) =>
                Effect.sync(() => {
                  written.push(text);
                }),
            }),
          ),
        ),
      ),
    );
    expect(written).toEqual(["https://node.test/s/1#m-msg-4"]);
  });
});

describe("followAnchors", () => {
  it("reveals each message the hash names, in order, and skips other hashes", async () => {
    const revealed: string[] = [];
    await Effect.runPromise(
      followAnchors.pipe(
        Effect.provide(
          pageOf(
            "https://node.test/",
            ["#m-msg-1", "#code=x", "", "#m-msg-7"],
            revealed,
          ),
        ),
      ),
    );
    expect(revealed).toEqual(["m-msg-1", "m-msg-7"]);
  });
});
