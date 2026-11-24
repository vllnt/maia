import { it } from "@effect/vitest";
import { Effect, Logger } from "effect";
import { describe, expect } from "vitest";

import {
  addFiles,
  failureOf,
  type KnowledgeTestStore,
  makeKnowledgeTestStore,
  OTHER_PROJECT,
  PROJECT,
  type TextFiles,
} from "../testing/store-fixture.js";

import { boundedSnippet, searchKnowledge, searchTerms } from "./search.js";

const withFacts = Effect.gen(function* () {
  const store = yield* makeKnowledgeTestStore;
  yield* addFiles(store, {
    files: [
      [
        "ops/launch.md",
        "The launch code is Hawthorn and it is rotated monthly.",
      ],
      ["ops/other.md", "Nothing about codes here, only weather."],
    ],
  });
  return store;
});

const manyNeedles = (count: number): TextFiles =>
  Array.from({ length: count }, (_, index) => [
    `n${String(index).padStart(2, "0")}.md`,
    `needle number ${String(index)}`,
  ]);

const find = (
  store: KnowledgeTestStore,
  query: string,
  options: { readonly limit?: number; readonly projectId?: string } = {},
) =>
  searchKnowledge(store.database, options.projectId ?? PROJECT, {
    query,
    ...(options.limit === undefined ? {} : { limit: options.limit }),
  });

describe("searchTerms", () => {
  it("splits on whitespace, drops terms under three characters and repeats", () => {
    expect(searchTerms("  the  an hawthorn  hawthorn ok launch ")).toEqual([
      "the",
      "hawthorn",
      "launch",
    ]);
  });

  it("counts characters, not bytes", () => {
    expect(searchTerms("日本 日本語")).toEqual(["日本語"]);
  });

  it("keeps at most eight terms", () => {
    expect(searchTerms("aaa bbb ccc ddd eee fff ggg hhh iii jjj")).toHaveLength(
      8,
    );
  });

  it("gives nothing for a query of short terms", () => {
    expect(searchTerms("a bb")).toEqual([]);
  });
});

describe("boundedSnippet", () => {
  it("folds whitespace into one line", () => {
    expect(boundedSnippet("  one\n\n two\t three ")).toBe("one two three");
  });

  it("cuts to the byte cap at a character boundary", () => {
    const snippet = boundedSnippet("é".repeat(400));
    expect(Buffer.byteLength(snippet, "utf8")).toBeLessThanOrEqual(512);
    expect(snippet).not.toContain("�");
    expect(snippet.length).toBeGreaterThan(200);
  });

  it("keeps a short excerpt whole", () => {
    expect(boundedSnippet("short")).toBe("short");
  });
});

describe("searchKnowledge", () => {
  it.effect(
    "finds a fact that only a knowledge file holds, whatever its case",
    () =>
      Effect.gen(function* () {
        const store = yield* withFacts;
        const found = find(store, "HAWTHORN");
        expect(found.via).toBe("index");
        expect(found.result).toMatchObject({
          hits: [{ path: "ops/launch.md" }],
          method: "project.knowledge.search",
          projectId: PROJECT,
          revision: "1",
        });
        expect(found.result.hits[0]?.snippet).toContain("Hawthorn");
      }),
  );

  it.effect("needs every term in the file", () =>
    Effect.gen(function* () {
      const store = yield* withFacts;
      expect(find(store, "launch hawthorn").result.hits).toHaveLength(1);
      expect(find(store, "launch zeppelin").result.hits).toEqual([]);
    }),
  );

  it.effect("gives another Project no hit", () =>
    Effect.gen(function* () {
      const store = yield* withFacts;
      const found = find(store, "hawthorn", { projectId: OTHER_PROJECT });
      expect(found.via).toBe("index");
      expect(found.result.hits).toEqual([]);
    }),
  );

  it.effect(
    "answers each Project from its own files when both hold the term",
    () =>
      Effect.gen(function* () {
        const store = yield* withFacts;
        yield* addFiles(store, {
          commandId: "command_other",
          files: [["theirs.md", "hawthorn grows in their Project too"]],
          projectId: OTHER_PROJECT,
        });
        expect(
          find(store, "hawthorn").result.hits.map(({ path }) => path),
        ).toEqual(["ops/launch.md"]);
        expect(
          find(store, "hawthorn", { projectId: OTHER_PROJECT }).result.hits.map(
            ({ path }) => path,
          ),
        ).toEqual(["theirs.md"]);
      }),
  );

  it.effect(
    "returns five hits by default, honours a limit and never passes twenty",
    () =>
      Effect.gen(function* () {
        const store = yield* makeKnowledgeTestStore;
        yield* addFiles(store, { files: manyNeedles(30) });
        expect(find(store, "needle").result.hits).toHaveLength(5);
        expect(find(store, "needle", { limit: 3 }).result.hits).toHaveLength(3);
        expect(find(store, "needle", { limit: 100 }).result.hits).toHaveLength(
          20,
        );
      }),
  );

  it.effect("bounds a snippet to 512 bytes", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, {
        files: [["long.md", `needle ${"word ".repeat(2000)}`]],
      });
      const snippet = find(store, "needle").result.hits[0]?.snippet ?? "";
      expect(snippet).toContain("needle");
      expect(Buffer.byteLength(snippet, "utf8")).toBeLessThanOrEqual(512);
    }),
  );

  it.effect(
    "refuses a query with no term of three characters and names the length",
    () =>
      Effect.gen(function* () {
        const store = yield* withFacts;
        const refusals = yield* Effect.forEach(
          ["", "   ", "ab", "ab cd"],
          (query) =>
            failureOf(
              Effect.try({
                catch: (error) => error,
                try: () => find(store, query),
              }),
            ),
        );
        refusals.forEach((refusal) => {
          expect(refusal).toEqual({
            code: "frame_invalid",
            message:
              "A knowledge search needs a term of at least 3 characters.",
          });
        });
      }),
  );

  it.effect("treats query syntax as plain words", () =>
    Effect.gen(function* () {
      const store = yield* withFacts;
      const found = find(store, 'hawthorn" OR "weather');
      expect(found.via).toBe("index");
      expect(found.result.hits).toEqual([]);
      expect(find(store, "hawthorn*").via).toBe("index");
    }),
  );

  it.effect("follows a replaced file and a removed file", () =>
    Effect.gen(function* () {
      const store = yield* withFacts;
      yield* addFiles(store, {
        commandId: "command_replace",
        expectedRevision: "1",
        files: [["ops/launch.md", "The launch code is Juniper now."]],
      });
      expect(find(store, "hawthorn").result.hits).toEqual([]);
      expect(find(store, "juniper").result.hits).toHaveLength(1);
      store.database
        .prepare(
          "DELETE FROM project_knowledge_files WHERE path = 'ops/launch.md'",
        )
        .run();
      expect(find(store, "juniper").result.hits).toEqual([]);
    }),
  );
});

describe("searchKnowledge without its index", () => {
  const withoutIndex = Effect.gen(function* () {
    const store = yield* withFacts;
    store.database.exec("DROP TABLE project_knowledge_index");
    return store;
  });

  it.effect("answers from a bounded scan and says so", () =>
    Effect.gen(function* () {
      const store = yield* withoutIndex;
      const found = find(store, "HAWTHORN");
      expect(found.via).toBe("scan");
      expect(found.result.hits).toMatchObject([{ path: "ops/launch.md" }]);
      expect(found.result.hits[0]?.snippet).toContain("Hawthorn");
    }),
  );

  it.effect("keeps the term rules and the Project filter", () =>
    Effect.gen(function* () {
      const store = yield* withoutIndex;
      expect(find(store, "launch zeppelin").result.hits).toEqual([]);
      expect(
        find(store, "hawthorn", { projectId: OTHER_PROJECT }).result.hits,
      ).toEqual([]);
      expect(() => find(store, "ab")).toThrow("at least 3 characters");
    }),
  );

  it.effect("limits the hits of a scan", () =>
    Effect.gen(function* () {
      const store = yield* makeKnowledgeTestStore;
      yield* addFiles(store, { files: manyNeedles(30) });
      store.database.exec("DROP TABLE project_knowledge_index");
      expect(find(store, "needle").result.hits).toHaveLength(5);
      expect(find(store, "needle", { limit: 100 }).result.hits).toHaveLength(
        20,
      );
    }),
  );

  it.effect("records through the logger that the scan answered", () =>
    Effect.gen(function* () {
      const store = yield* withoutIndex;
      const logged: unknown[] = [];
      yield* store.operations
        .searchProjectKnowledge(PROJECT, { query: "hawthorn" })
        .pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ message }) => {
                logged.push(message);
              }),
            ]),
          ),
        );
      expect(logged).toEqual([
        [
          "The Project knowledge index could not answer; a bounded scan answered instead.",
        ],
      ]);
    }),
  );

  it.effect("stays quiet while the index answers", () =>
    Effect.gen(function* () {
      const store = yield* withFacts;
      const logged: unknown[] = [];
      yield* store.operations
        .searchProjectKnowledge(PROJECT, { query: "hawthorn" })
        .pipe(
          Effect.provide(
            Logger.layer([
              Logger.make(({ message }) => {
                logged.push(message);
              }),
            ]),
          ),
        );
      expect(logged).toEqual([]);
    }),
  );
});
