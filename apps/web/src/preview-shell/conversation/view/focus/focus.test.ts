import { describe, expect, it } from "vitest";

import { keyBindingsOf, resolveKey } from "../../../frame";
import { COMMANDS } from "../../../topbar";

import { type FocusTarget, mayTakeFocus, openFocusOf } from "./focus";

describe("where the focus lands when a conversation opens", () => {
  it("puts a New Session draft in its composer and every other conversation in itself", () => {
    expect(openFocusOf("new")).toBe("composer");
    expect(openFocusOf("session")).toBe("conversation");
    expect(openFocusOf("project")).toBe("conversation");
    expect(openFocusOf("agent")).toBe("conversation");
  });

  it("leaves the rail and the panel their focus, and takes it from nowhere or the centre", () => {
    const page = {
      get body(): FocusTarget {
        return body;
      },
    };
    const body: FocusTarget = { ownerDocument: page };
    const field: FocusTarget = { ownerDocument: page };
    const row: FocusTarget = { ownerDocument: page };
    const centre = { contains: (node: FocusTarget) => node === field };
    expect(mayTakeFocus(body, centre)).toBe(true);
    expect(mayTakeFocus(field, centre)).toBe(true);
    expect(mayTakeFocus(row, centre)).toBe(false);
  });
});

const press = (key: string, at: number, inTextField: boolean) => ({
  altKey: false,
  at,
  ctrlKey: false,
  inTextField,
  key,
  metaKey: false,
});

describe("G then I once the conversation holds the focus", () => {
  const bindings = keyBindingsOf(COMMANDS);

  it("opens the Inbox instead of typing gi", () => {
    const first = resolveKey({}, press("g", 0, false), bindings);
    expect(first.handled).toBe(true);
    const second = resolveKey(first.state, press("i", 200, false), bindings);
    expect(second.action).toBe("go-inbox");
  });

  it("types in a focused composer, which is why the composer no longer takes the focus on open", () => {
    expect(resolveKey({}, press("g", 0, true), bindings).handled).toBe(false);
  });
});
