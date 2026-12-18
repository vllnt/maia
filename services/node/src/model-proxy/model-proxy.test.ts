import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect, FileSystem } from "effect";

import { isTestFile } from "../testing/source-tree.js";

const EFFECT = /^effect(?:\/|$)/u;
/** What each production file of the scope may load at run time. */
const RUNTIME: Readonly<Record<string, readonly RegExp[]>> = {
  ["index.ts"]: [/^\.\/(?:node-http|proxy)\.js$/u],
  /** The single platform adapter adds Node's HTTP modules and Effect's Node streams. */
  ["node-http.ts"]: [
    EFFECT,
    /^node:https?$/u,
    /^@effect\/platform-node-shared\/NodeStream$/u,
    /^\.\/proxy\.js$/u,
  ],
  /** The library runs on Effect alone. */
  ["proxy.ts"]: [EFFECT],
};
/** The types the library names: the secret-store service's and the protocol's. */
const TYPES = [/^\.\.\/secret-store\/index\.js$/u, /^@maiaos\/protocol$/u];
const SECRET_STORE = "../secret-store/index.js";

const IMPORT =
  /^(?:import|export)\s+(?<kind>type\s+)?(?<names>[^;]*?)\s*from\s+"(?<specifier>[^"]+)"/gmu;
/** Side-effect and dynamic loads always run. */
const BARE_LOADS = [
  /^import\s+"(?<specifier>[^"]+)"/gmu,
  /\bimport\s*\(\s*"(?<specifier>[^"]+)"/gmu,
];

type Load = { names: string[]; runtime: boolean; specifier: string };

/** Every load of a source; a load whose names are all `type` leaves no code. */
const loadsOf = (source: string): Load[] => [
  ...[...source.matchAll(IMPORT)].flatMap(({ groups }) => {
    if (groups?.specifier === undefined) return [];
    const names = (groups.names ?? "")
      .replaceAll(/[{}]/gu, "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "");
    const typeOnly =
      groups.kind !== undefined ||
      (names.length > 0 && names.every((name) => name.startsWith("type ")));
    return [{ names, runtime: !typeOnly, specifier: groups.specifier }];
  }),
  ...BARE_LOADS.flatMap((pattern) =>
    [...source.matchAll(pattern)].flatMap(({ groups }) =>
      groups?.specifier === undefined
        ? []
        : [{ names: [], runtime: true, specifier: groups.specifier }],
    ),
  ),
];

const outside = (specifiers: string[], allowed: readonly RegExp[]) =>
  specifiers.filter(
    (specifier) => !allowed.some((pattern) => pattern.test(specifier)),
  );

const runtimeOutside = (source: string, allowed: readonly RegExp[]) =>
  outside(
    loadsOf(source)
      .filter(({ runtime }) => runtime)
      .map(({ specifier }) => specifier),
    allowed,
  );

describe("model proxy imports", () => {
  it.effect(
    "reach only Effect, the secret-store service's types and protocol types",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = new URL(".", import.meta.url).pathname;
        const files = (yield* fileSystem.readDirectory(directory)).filter(
          (name) => name.endsWith(".ts") && !isTestFile(name),
        );
        const sources = yield* Effect.forEach(files, (name) =>
          fileSystem.readFileString(`${directory}${name}`),
        );
        const service = yield* fileSystem.readFileString(
          `${directory}../secret-store/service.ts`,
        );
        const proxy = loadsOf(sources[files.indexOf("proxy.ts")] ?? "");
        const typeLoads = proxy.filter(({ runtime }) => !runtime);
        const storeNames = typeLoads
          .filter(({ specifier }) => specifier === SECRET_STORE)
          .flatMap(({ names }) =>
            names.map((name) => name.replace(/^type\s+/u, "")),
          );

        expect(files.toSorted()).toEqual(Object.keys(RUNTIME).toSorted());
        expect(
          files.map((name, index) =>
            runtimeOutside(sources[index] ?? "", RUNTIME[name] ?? []),
          ),
        ).toEqual(files.map(() => []));
        expect(
          outside(
            typeLoads.map(({ specifier }) => specifier),
            [EFFECT, ...TYPES],
          ),
        ).toEqual([]);
        expect(storeNames.toSorted()).toEqual([
          "SecretRef",
          "SecretStoreService",
        ]);
        expect(
          storeNames.filter(
            (name) => !new RegExp(`export type ${name}\\b`, "u").test(service),
          ),
        ).toEqual([]);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );

  it("sees static, side-effect and dynamic loads and skips type loads", () => {
    const probe = [
      'import { a } from "node:fs";',
      'import "node:net";',
      'const b = import("node:dns");',
      'import type { C } from "node:os";',
      'import { type D } from "node:tls";',
    ].join("\n");
    expect(runtimeOutside(probe, RUNTIME["proxy.ts"] ?? []).toSorted()).toEqual(
      ["node:dns", "node:fs", "node:net"],
    );
  });
});
