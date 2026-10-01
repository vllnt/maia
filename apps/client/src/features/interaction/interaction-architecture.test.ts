import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { Effect } from "effect";

const source = (name: string) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => readFile(new URL(name, import.meta.url), "utf8"),
  });
void test("interaction features consume client-core, never native or execution authority", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const files = yield* Effect.forEach(
        [
          "interaction-card.tsx",
          "interaction-panel.tsx",
          "interaction-drafts.ts",
          "interaction-owner.tsx",
          "use-interaction.ts",
        ],
        source,
      );
      assert.doesNotMatch(
        files.join("\n"),
        /@maiaos\/sdk|@tauri-apps|__TAURI|dangerouslySetInnerHTML|WebView|workspace\.select|session\.(?:start|create)|turn\.send|setTimeout|setInterval/u,
      );
      assert.match(files[0] ?? "", /does not authorize any operation/u);
      assert.match(files[4] ?? "", /Fiber\.interrupt/u);
      const adapter = yield* source(
        "../../platform/desktop/desktop-interaction.ts",
      );
      assert.match(
        adapter,
        /createLocalNodeClient\(makeDesktopTerminalTransport\(invoke\)\)/u,
      );
      assert.match(adapter, /unavailableInteractionLayer/u);
    }),
  ));
void test("the route owns recovery above scope reloads and responsive portfolio mounts", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const route = yield* source("../../app/index.tsx");
      const portfolio = yield* source("../workspace/portfolio/browser.tsx");
      const owner = yield* source("interaction-owner.tsx");
      assert.match(
        route,
        /<InteractionOwnerProvider>\s*<WorkspaceScopeBoundary\s*\/>\s*<\/InteractionOwnerProvider>/u,
      );
      assert.match(owner, /useInteractionOwner\(\)/u);
      assert.match(portfolio, /useOwnedInteractions\(\)/u);
      assert.doesNotMatch(portfolio, /useInteractionOwner\(\)/u);
      assert.match(
        portfolio,
        /key=\{JSON\.stringify\(visible\.page\.interactionTarget\)\}/u,
      );
    }),
  ));
