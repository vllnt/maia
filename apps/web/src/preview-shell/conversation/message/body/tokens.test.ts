import { describe, expect, it } from "vitest";

import type { MentionTarget } from "../../../mentions";

import { type LinkSource, type LinkToken, tokensOf } from "./tokens";

const target = (
  kind: MentionTarget["kind"],
  id: string,
  label: string,
): MentionTarget => ({
  href: `/preview/w/ws-1/${kind}/${id}`,
  id,
  kind,
  label,
  projectIds: [],
  scope: { workspaceId: "ws-1" },
});

const SOURCE: LinkSource = {
  candidates: [
    target("agent", "agent-1", "Reviewer"),
    target("project", "proj-1", "Pantry"),
    target("session", "ses_01HXYZ", "Fix the login"),
  ],
  files: ["src/app/page.tsx", "README.md"],
};

const kinds = (tokens: readonly LinkToken[]) =>
  tokens.map((token) => [token.kind, token.text]);

const joined = (tokens: readonly LinkToken[]) =>
  tokens.map(({ text }) => text).join("");

describe("tokensOf", () => {
  it("keeps text with nothing to link as one run", () => {
    expect(kinds(tokensOf("Nothing to see here.", SOURCE))).toEqual([
      ["text", "Nothing to see here."],
    ]);
  });

  it("links a mention of a known Agent and Project", () => {
    const tokens = tokensOf("Ask @Reviewer about ~Pantry today", SOURCE);
    expect(kinds(tokens)).toEqual([
      ["text", "Ask "],
      ["mention", "@Reviewer"],
      ["text", " about "],
      ["mention", "~Pantry"],
      ["text", " today"],
    ]);
    expect(joined(tokens)).toBe("Ask @Reviewer about ~Pantry today");
  });

  it("leaves an unknown mention as text", () => {
    expect(kinds(tokensOf("Ask @Nobody", SOURCE))).toEqual([
      ["text", "Ask @Nobody"],
    ]);
  });

  it("links a URL without its closing punctuation", () => {
    const tokens = tokensOf("See (https://example.com/a?b=1).", SOURCE);
    expect(kinds(tokens)).toEqual([
      ["text", "See ("],
      ["url", "https://example.com/a?b=1"],
      ["text", ")."],
    ]);
    expect(tokens[1]).toMatchObject({ href: "https://example.com/a?b=1" });
  });

  it("links a bare id of a known Session and leaves other ids plain", () => {
    const tokens = tokensOf("Started ses_01HXYZ and ses_404.", SOURCE);
    expect(kinds(tokens)).toEqual([
      ["text", "Started "],
      ["mention", "ses_01HXYZ"],
      ["text", " and ses_404."],
    ]);
    expect(tokens[1]).toMatchObject({ target: { id: "ses_01HXYZ" } });
  });

  it("links a listed file with its line, inside backticks", () => {
    const tokens = tokensOf("Changed `src/app/page.tsx:42` now", SOURCE);
    expect(kinds(tokens)).toEqual([
      ["text", "Changed `"],
      ["file", "src/app/page.tsx:42"],
      ["text", "` now"],
    ]);
    expect(tokens[1]).toMatchObject({ line: 42, path: "src/app/page.tsx" });
  });

  it("links ./ paths and paths with a column, keyed by the listed path", () => {
    expect(tokensOf("./README.md:3:9", SOURCE)[0]).toMatchObject({
      kind: "file",
      line: 3,
      path: "README.md",
    });
  });

  it("leaves a path the Node did not list as text", () => {
    expect(kinds(tokensOf("Edit src/other.ts:1", SOURCE))).toEqual([
      ["text", "Edit src/other.ts:1"],
    ]);
  });

  it("keeps the text whole and the offsets right", () => {
    const text =
      "@Reviewer opened README.md, see https://docs.example and ses_01HXYZ.";
    const tokens = tokensOf(text, SOURCE);
    expect(joined(tokens)).toBe(text);
    expect(
      tokens.map((token) => text.slice(token.at, token.at + token.text.length)),
    ).toEqual(tokens.map((token) => token.text));
  });

  it("links nothing with an empty source", () => {
    expect(
      kinds(
        tokensOf("@Reviewer README.md https://docs.example", {
          candidates: [],
          files: [],
        }),
      ),
    ).toEqual([
      ["text", "@Reviewer README.md "],
      ["url", "https://docs.example"],
    ]);
  });
});
