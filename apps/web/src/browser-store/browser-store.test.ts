import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { Effect } from "effect";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import { readKey, writeKey } from "./browser-store";

const inMemory = <TValue>(
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
) => Effect.runSync(Effect.provide(program, KeyValueStore.layerMemory));

const SRC = resolve(import.meta.dirname, "..");

/** The folders that may name the browser's storage: this store, and the connection, which keeps the sign-in. */
const OWNERS = new Set(["browser-store", "connection", "testing"]);

/** Each way a page can keep a value in the browser: local and session storage, IndexedDB and cookies. */
const BROWSER_STORAGE =
  /\b(?:localStorage|sessionStorage|indexedDB)\b|\bdocument\.cookie\b/u;

/** Every source file under `src`, tests left out. */
const sourcesIn = (folder: string): readonly string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return sourcesIn(path);
    return /\.tsx?$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)
      ? [path]
      : [];
  });

describe("the browser store", () => {
  it("reads back what it kept, and none for an absent key", () => {
    expect(inMemory(Effect.andThen(writeKey("k", "v"), readKey("k")))).toBe(
      "v",
    );
    expect(inMemory(readKey("absent"))).toBeUndefined();
  });

  it("is the one door to the browser's storage outside the connection", () => {
    expect(
      sourcesIn(SRC)
        .map((file) => relative(SRC, file))
        .filter((file) => !OWNERS.has(file.split("/")[0] ?? ""))
        .filter((file) =>
          BROWSER_STORAGE.test(readFileSync(join(SRC, file), "utf8")),
        )
        .map(
          (file) =>
            `src/${file} reads the browser's storage itself: keep the value with readKey and writeKey from src/browser-store, run with runInBrowser.`,
        ),
    ).toStrictEqual([]);
  });

  it.each([
    "localStorage.getItem(key)",
    "window.sessionStorage.setItem(key, value)",
    "indexedDB.open('maia')",
    "document.cookie = value",
  ])("finds the browser's storage in %s", (line) => {
    expect(BROWSER_STORAGE.test(line)).toBe(true);
  });
});
