import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { PREVIEW_DATA } from "../../testing/workspace";

import { createDraftStore, prefillNewSessionDraft } from "./drafts";
import { subjectOf } from "./lookup";

describe("createDraftStore", () => {
  it("reads an empty draft for a conversation it has not seen", () => {
    expect(createDraftStore().read("session:a")).toBe("");
  });

  it("keeps each conversation's draft apart", () => {
    const store = createDraftStore();
    store.write("session:a", "first");
    store.write("project:b", "second");
    expect(store.read("session:a")).toBe("first");
    expect(store.read("project:b")).toBe("second");
  });

  it("returns the latest write and clears on an empty one", () => {
    const store = createDraftStore();
    store.write("session:a", "one");
    store.write("session:a", "one two");
    expect(store.read("session:a")).toBe("one two");
    store.write("session:a", "");
    expect(store.read("session:a")).toBe("");
  });

  it("does not share drafts between stores", () => {
    const first = createDraftStore();
    const second = createDraftStore();
    first.write("session:a", "mine");
    expect(second.read("session:a")).toBe("");
  });
});

/** `null`, the one value `Storage` answers for a key it lacks. */
const NONE = JSON.parse("null") as null;

/** A browser storage that outlives the page: what a reload reads back. */
const storageOf = (values: Map<string, string>): Storage =>
  ({
    clear: () => {
      values.clear();
    },
    getItem: (key: string) => values.get(key) ?? NONE,
    key: () => NONE,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  }) satisfies Storage;

describe("createDraftStore across a reload", () => {
  it("reads each conversation's unsent draft back after the page loads again", () => {
    const values = new Map<string, string>();
    const layer = KeyValueStore.layerStorage(() => storageOf(values));
    createDraftStore(layer).write("session:a", "half a prompt");
    const reloaded = createDraftStore(layer);
    expect(reloaded.read("session:a")).toBe("half a prompt");
    expect(reloaded.read("session:b")).toBe("");
  });

  it("forgets a draft once it is cleared, so a reload shows an empty field", () => {
    const values = new Map<string, string>();
    const layer = KeyValueStore.layerStorage(() => storageOf(values));
    const store = createDraftStore(layer);
    store.write("session:a", "sent soon");
    store.write("session:a", "");
    expect(createDraftStore(layer).read("session:a")).toBe("");
    expect(values.size).toBe(0);
  });
});

describe("prefillNewSessionDraft", () => {
  it("fills the draft the Project's New Session opens with, and no other", () => {
    const store = createDraftStore();
    prefillNewSessionDraft(store, "pantry", "Change the instructions");
    const fresh = subjectOf(PREVIEW_DATA, { kind: "new", projectId: "pantry" });
    const manager = subjectOf(PREVIEW_DATA, {
      kind: "project",
      projectId: "pantry",
    });
    expect(store.read(fresh?.key ?? "")).toBe("Change the instructions");
    expect(store.read(manager?.key ?? "")).toBe("");
  });
});
