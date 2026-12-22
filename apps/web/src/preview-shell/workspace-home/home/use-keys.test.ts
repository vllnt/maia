import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionRow } from "../..";
import type { HomeRow } from "../list";

import { focuserOf } from "./use-keys";

const rowOf = (id: string): HomeRow => {
  const session: SessionRow = {
    age: "1h",
    executor: "alpha",
    id,
    result: "",
    status: "idle",
    statusLine: "",
    title: id,
    when: "1h ago",
  };
  return { line: "", projectName: "Web", session };
};

/** A row's link as the list renders it: Tab reaches the active row's link alone. */
const linkOf = (tabIndex: number) => {
  const focused: number[] = [];
  const link = Object.assign(Object.create(null) as HTMLAnchorElement, {
    focus: () => {
      focused.push(tabIndex);
    },
    tabIndex,
  });
  return { focused, link };
};

/** The frames `requestAnimationFrame` queued. */
const frames: (() => void)[] = [];

beforeEach(() => {
  frames.length = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frames.push(callback);
    return frames.length;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const runFrame = () => {
  frames.splice(0).forEach((callback) => {
    callback();
  });
};

describe("focuserOf", () => {
  it("focuses a row far from the viewport once it renders, while the keys still stand on it", () => {
    const links = new Map<string, HTMLAnchorElement>();
    const active: string[] = [];
    const focusAt = focuserOf([rowOf("a"), rowOf("b")], links, (id) => {
      active.push(id);
    });
    focusAt(1);
    const { focused, link } = linkOf(0);
    links.set("b", link);
    runFrame();
    expect(active).toEqual(["b"]);
    expect(focused).toEqual([0]);
  });

  it("leaves the focus alone when a later key moved the keys on before the row rendered", () => {
    const links = new Map<string, HTMLAnchorElement>();
    const active: string[] = [];
    const focusAt = focuserOf([rowOf("a"), rowOf("b")], links, (id) => {
      active.push(id);
    });
    focusAt(1);
    // The row renders as one the keys no longer stand on: Tab skips it.
    const { focused, link } = linkOf(-1);
    links.set("b", link);
    runFrame();
    expect(active).toEqual(["b"]);
    expect(focused).toEqual([]);
  });
});
