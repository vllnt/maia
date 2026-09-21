import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Effect } from "effect";

void test("portfolio browsing cannot acquire conversation or execution selection authority", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sources = yield* Effect.forEach(
        ["portfolio-browser.tsx", "portfolio-page.ts"],
        (name) =>
          Effect.tryPromise({
            catch: (error) => error,
            try: () => readFile(new URL(name, import.meta.url), "utf8"),
          }),
      );
      const source = sources.join("\n");
      assert.doesNotMatch(
        source,
        /workspace\.select|selectWorkspace|onSelectFocus|from ["'][^"']*voice|setDraft|previewVoice|@tauri-apps|@maiaos\/sdk/u,
      );
      assert.match(source, /userSelect="text"/u);
      assert.doesNotMatch(source, /<Text[^>]*\bselectable/u);
    }),
  ));
