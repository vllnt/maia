import { describe, expect, it } from "vitest";

import {
  DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS,
  KNOWN_CODE_HOSTS,
  MAX_PROJECT_KNOWLEDGE_BYTES,
  MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
  MAX_PROJECT_KNOWLEDGE_FILES,
  MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
  MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS,
  PROJECT_KNOWLEDGE_CONTEXT_BYTES,
} from "./policy.js";
import {
  PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
  PROJECT_SCHEMA_VERSION,
  REPOSITORY_SCHEMA_VERSION,
  WORKSPACE_CHECKOUT_SCHEMA_VERSION,
  WORKSPACE_CONTEXT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
} from "./version.js";

describe("project knowledge limits", () => {
  it("keeps a chunk inside a file and a file inside the whole set", () => {
    expect(MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES).toBeLessThan(
      MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
    );
    expect(MAX_PROJECT_KNOWLEDGE_FILE_BYTES).toBeLessThan(
      MAX_PROJECT_KNOWLEDGE_BYTES,
    );
    expect(MAX_PROJECT_KNOWLEDGE_FILES).toBeGreaterThan(0);
  });

  it("carries less in a turn than one file may hold, so a larger set needs a search", () => {
    expect(PROJECT_KNOWLEDGE_CONTEXT_BYTES).toBeLessThan(
      MAX_PROJECT_KNOWLEDGE_FILE_BYTES,
    );
  });

  it("answers a search with at most the hits it allows", () => {
    expect(DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS).toBeGreaterThan(0);
    expect(DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS).toBeLessThanOrEqual(
      MAX_PROJECT_KNOWLEDGE_SEARCH_HITS,
    );
    expect(MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS).toBe(3);
  });
});

describe("known code hosts", () => {
  it("names the one host Maia supports today", () => {
    expect(KNOWN_CODE_HOSTS).toEqual([{ host: "github.com", kind: "github" }]);
  });
});

describe("project workspace schema versions", () => {
  it("start at version 1", () => {
    [
      PROJECT_CONTEXT_NOTE_SCHEMA_VERSION,
      PROJECT_SCHEMA_VERSION,
      REPOSITORY_SCHEMA_VERSION,
      WORKSPACE_CHECKOUT_SCHEMA_VERSION,
      WORKSPACE_CONTEXT_SCHEMA_VERSION,
      WORKSPACE_SCHEMA_VERSION,
      WORKSPACE_SYSTEM_PROMPT_INPUT_SCHEMA_VERSION,
    ].forEach((version) => {
      expect(version).toBe(1);
    });
  });
});
