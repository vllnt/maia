import {
  PANEL_SESSION_STORAGE_KEY,
  type SessionStorage,
} from "@maiaos/sdk/browser/effect";
import { describe, expect, it } from "vitest";

import {
  REMEMBER_KEY,
  rememberingStorage,
  remembers,
  setRemembered,
} from "./remember";

const KEY = PANEL_SESSION_STORAGE_KEY;

const storage = () => {
  const values = new Map<string, string>();
  const store: SessionStorage = {
    getItem: (key) => values.get(key) ?? (JSON.parse("null") as null),
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { store, values };
};

describe("keeping the sign-in on this device", () => {
  it("is off by default, so the value stays in the tab's session storage (#389)", () => {
    const session = storage();
    const local = storage();
    const kept = rememberingStorage(session.store, local.store);
    kept?.setItem(KEY, "v1");
    expect(session.values.get(KEY)).toBe("v1");
    expect(local.values.has(KEY)).toBe(false);
    expect(remembers(local.store)).toBe(false);
  });

  it("when the person turned it on, the value lands in local storage and every tab reads it", () => {
    const session = storage();
    const local = storage();
    local.values.set(REMEMBER_KEY, "true");
    const kept = rememberingStorage(session.store, local.store);
    kept?.setItem(KEY, "v1");
    expect(local.values.get(KEY)).toBe("v1");
    expect(session.values.has(KEY)).toBe(false);
    const otherTab = rememberingStorage(storage().store, local.store);
    expect(otherTab?.getItem(KEY)).toBe("v1");
    expect(remembers(local.store)).toBe(true);
  });

  it("keeps the value in the tab alone when the person turned it off", () => {
    const session = storage();
    const local = storage();
    local.values.set(REMEMBER_KEY, "false");
    const kept = rememberingStorage(session.store, local.store);
    kept?.setItem(KEY, "v1");
    expect(session.values.get(KEY)).toBe("v1");
    expect(local.values.has(KEY)).toBe(false);
    expect(
      rememberingStorage(storage().store, local.store)?.getItem(KEY),
    ).toBeNull();
  });

  it("moves a value an earlier default left in local storage into the tab, keeping no copy", () => {
    const session = storage();
    const local = storage();
    local.values.set(KEY, "v1");
    expect(rememberingStorage(session.store, local.store)?.getItem(KEY)).toBe(
      "v1",
    );
    expect(session.values.get(KEY)).toBe("v1");
    expect(local.values.has(KEY)).toBe(false);
  });

  it("clears both places on removal, so a sign-out leaves no copy", () => {
    const session = storage();
    const local = storage();
    session.values.set(KEY, "old");
    local.values.set(KEY, "v1");
    rememberingStorage(session.store, local.store)?.removeItem(KEY);
    expect(session.values.has(KEY)).toBe(false);
    expect(local.values.has(KEY)).toBe(false);
  });

  it("falls back to the tab's storage where local storage is blocked", () => {
    const session = storage();
    expect(rememberingStorage(session.store)).toBe(session.store);
    expect(remembers()).toBe(false);
  });

  it("keeps the value in the tab's memory where session storage is blocked, never in local storage without the person's choice", () => {
    const local = storage();
    const kept = rememberingStorage(undefined, local.store);
    kept.setItem(KEY, "v1");
    expect(kept.getItem(KEY)).toBe("v1");
    expect(local.values.has(KEY)).toBe(false);
    expect(rememberingStorage(undefined, local.store).getItem(KEY)).toBeNull();
    kept.removeItem(KEY);
    expect(kept.getItem(KEY)).toBeNull();
    const alone = rememberingStorage();
    alone.setItem(KEY, "v2");
    expect(alone.getItem(KEY)).toBe("v2");
  });

  it("keeps the value in local storage where session storage is blocked, once the person turned remembering on", () => {
    const local = storage();
    local.values.set(REMEMBER_KEY, "true");
    rememberingStorage(undefined, local.store).setItem(KEY, "v1");
    expect(local.values.get(KEY)).toBe("v1");
  });

  it("moves the held value when the choice changes, so the tab stays signed in", () => {
    const session = storage();
    const local = storage();
    local.values.set(KEY, "v1");
    setRemembered(false, { local: local.store, session: session.store });
    expect(local.values.get(REMEMBER_KEY)).toBe("false");
    expect(session.values.get(KEY)).toBe("v1");
    expect(local.values.has(KEY)).toBe(false);
    setRemembered(true, { local: local.store, session: session.store });
    expect(local.values.get(KEY)).toBe("v1");
    expect(session.values.has(KEY)).toBe(false);
  });
});
