import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  PRESENTATION_CATALOG_DIGEST,
  PRESENTATION_CATALOG_VERSION,
} from "@maiaos/client-core/presentation";
import { Effect } from "effect";

import { admitDirectory } from "./spec.ts";

const page = {
  authority: "operator-local",
  catalogDigest: PRESENTATION_CATALOG_DIGEST,
  catalogVersion: PRESENTATION_CATALOG_VERSION,
  generation: 1,
  method: "presentation.workspace-directory.show",
  nodeInstanceId: "instance_one",
  releaseQualified: false,
  resources: { items: [], method: "container.list" },
  spec: {
    elements: {
      directory: { children: [], props: {}, type: "WorkspaceDirectory" },
    },
    root: "directory",
  },
  viewId: "view_one",
};
void test("directory adapts only the admitted graph without aliasing mutable renderer children", () => {
  const admitted = admitDirectory(page);
  assert.deepEqual(admitted.spec, page.spec);
  assert.notEqual(
    admitted.spec.elements.directory?.children,
    page.spec.elements.directory.children,
  );
  assert.equal(Object.hasOwn(admitted.spec, "resources"), false);
  assert.deepEqual(admitted.page.resources.items, []);
});
void test("directory refuses unknown components and generated behavior before rendering", () => {
  [
    { ...page.spec.elements.directory, type: "Text" },
    { ...page.spec.elements.directory, on: { press: { action: "fetch" } } },
    {
      ...page.spec.elements.directory,
      props: { url: "https://example.invalid" },
    },
    { ...page.spec.elements.directory, visible: true },
    { ...page.spec.elements.directory, repeat: { statePath: "/items" } },
    { ...page.spec.elements.directory, children: ["directory"] },
  ].forEach((element) => {
    assert.throws(() =>
      admitDirectory({
        ...page,
        spec: { ...page.spec, elements: { directory: element } },
      }),
    );
  });
  assert.throws(() =>
    admitDirectory({ ...page, catalogDigest: "sha256:" + "0".repeat(64) }),
  );
  assert.throws(() =>
    admitDirectory({ ...page, spec: { ...page.spec, state: {} } }),
  );
});
void test("mounted directory pins its authored registry and leaves the route recovery owner in place", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const source = yield* Effect.promise(() =>
        readFile(new URL("directory.tsx", import.meta.url), "utf8"),
      );
      assert.match(source, /includeStandard=\{false\}/u);
      assert.match(source, /satisfies Pick<\s*ComponentRegistry,/u);
      assert.match(source, /admitDirectory\(input\)/u);
      const browser = yield* Effect.promise(() =>
        readFile(
          new URL("../workspace/portfolio-browser.tsx", import.meta.url),
          "utf8",
        ),
      );
      assert.match(browser, /<WorkspaceDirectory/u);
      const legacy = yield* Effect.promise(() =>
        readFile(
          new URL("../workspace/portfolio-page.ts", import.meta.url),
          "utf8",
        ),
      );
      assert.doesNotMatch(legacy, /service\.(containers|sessions)\(/u);
      assert.match(browser, /<SessionList/u);
      const sessions = yield* Effect.promise(() =>
        readFile(new URL("sessions.tsx", import.meta.url), "utf8"),
      );
      assert.match(sessions, /includeStandard=\{false\}/u);
      assert.match(
        sessions,
        /presentationSessionListResultSchema\.parse\(input\)/u,
      );
      assert.match(sessions, /handlers=\{\{\}\}/u);
      const route = yield* Effect.promise(() =>
        readFile(new URL("../../app/index.tsx", import.meta.url), "utf8"),
      );
      assert.match(
        route,
        /<InteractionOwnerProvider>[\s\S]*<WorkspaceScopeBoundary/u,
      );
    }),
  ));
