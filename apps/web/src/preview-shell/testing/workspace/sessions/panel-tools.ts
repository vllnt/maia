import type { PanelTools } from "../../../dock";

/** The right panel's tool panes: one Session of the Pantry Project, mid-review. No Node read serves them yet. */
export const PANEL_TOOLS: PanelTools = {
  browser: { url: "http://127.0.0.1:5173/recipes" },
  changes: [
    {
      deletions: 3,
      hunks: [
        {
          header: "@@ -12,9 +12,13 @@ export const scaleRecipe = (",
          lines: [
            "   recipe: Recipe,",
            "   servings: number,",
            " ): Recipe => {",
            "-  const factor = servings / recipe.servings;",
            "-  return { ...recipe, servings };",
            "+  if (servings <= 0) return recipe;",
            "+  const factor = servings / recipe.servings;",
            "+  const items = recipe.items.map((item) => ({",
            "+    ...item,",
            "+    amount: roundAmount(item.amount * factor),",
            "+  }));",
            "+  return { ...recipe, items, servings };",
            " };",
            "-",
          ],
        },
      ],
      insertions: 7,
      path: "src/recipes/scale.ts",
      status: "modified",
    },
    {
      deletions: 0,
      hunks: [
        {
          header: "@@ -0,0 +1,8 @@",
          lines: [
            '+import { describe, expect, it } from "vitest";',
            "+",
            '+import { scaleRecipe } from "./scale";',
            "+",
            '+describe("scaleRecipe", () => {',
            '+  it("keeps a recipe for zero servings", () => {});',
            '+  it("rounds scaled amounts", () => {});',
            "+});",
          ],
        },
      ],
      insertions: 8,
      path: "src/recipes/scale.test.ts",
      status: "added",
    },
    {
      deletions: 1,
      hunks: [
        {
          header: "@@ -1,4 +1,4 @@",
          lines: [
            "-export const roundAmount = (n: number) => Math.round(n);",
            "+export const roundAmount = (n: number) => Math.round(n * 4) / 4;",
            " ",
            ' export const UNITS = ["g", "ml", "pc"] as const;',
          ],
        },
      ],
      insertions: 1,
      path: "src/recipes/round.ts",
      status: "modified",
    },
  ],
  files: {
    branch: "fix/scale-zero-servings",
    contents: [
      {
        lines: ["{", '  "name": "pantry",', '  "private": true', "}"],
        path: "package.json",
      },
      {
        lines: ["# Pantry", "", "Plan meals from what is in the cupboard."],
        path: "README.md",
      },
      {
        lines: [
          "export const roundAmount = (n: number) => Math.round(n * 4) / 4;",
          "",
          'export const UNITS = ["g", "ml", "pc"] as const;',
        ],
        path: "src/recipes/round.ts",
      },
      {
        lines: [
          'import type { Recipe } from "./recipe";',
          'import { roundAmount } from "./round";',
          "",
          "export const scaleRecipe = (",
          "  recipe: Recipe,",
          "  servings: number,",
          "): Recipe => {",
          "  if (servings <= 0) return recipe;",
          "  const factor = servings / recipe.servings;",
          "  const items = recipe.items.map((item) => ({",
          "    ...item,",
          "    amount: roundAmount(item.amount * factor),",
          "  }));",
          "  return { ...recipe, items, servings };",
          "};",
        ],
        path: "src/recipes/scale.ts",
      },
    ],
    tree: [
      {
        children: [
          {
            children: [
              { name: "recipe.ts", path: "src/recipes/recipe.ts" },
              {
                change: "modified",
                name: "round.ts",
                path: "src/recipes/round.ts",
              },
              {
                change: "modified",
                name: "scale.ts",
                path: "src/recipes/scale.ts",
              },
              {
                change: "added",
                name: "scale.test.ts",
                path: "src/recipes/scale.test.ts",
              },
            ],
            name: "recipes",
            path: "src/recipes",
          },
          { name: "main.ts", path: "src/main.ts" },
        ],
        name: "src",
        path: "src",
      },
      { name: "package.json", path: "package.json" },
      { name: "README.md", path: "README.md" },
    ],
  },
  logs: [
    {
      at: "22:01:04",
      id: "l1",
      level: "info",
      source: "session",
      text: "Turn started",
    },
    {
      at: "22:01:06",
      id: "l2",
      level: "debug",
      source: "worktree",
      text: "Checked out fix/scale-zero-servings",
    },
    {
      at: "22:01:19",
      id: "l3",
      level: "info",
      source: "terminal",
      text: "Ran pnpm test (exit 1)",
    },
    {
      at: "22:01:20",
      id: "l4",
      level: "warn",
      source: "session",
      text: "1 test failed: rounds scaled amounts",
    },
    {
      at: "22:02:41",
      id: "l5",
      level: "info",
      source: "terminal",
      text: "Ran pnpm test (exit 0)",
    },
    {
      at: "22:02:55",
      id: "l6",
      level: "error",
      source: "review",
      text: "Check lint failed on the pull request",
    },
    {
      at: "22:03:02",
      id: "l7",
      level: "info",
      source: "session",
      text: "Waiting for your answer",
    },
  ],
  logsStreaming: true,
  pullRequest: {
    base: "main",
    branch: "fix/scale-zero-servings",
    checks: [
      { duration: "1m 12s", id: "c1", name: "typecheck", status: "passed" },
      { duration: "2m 40s", id: "c2", name: "unit tests", status: "passed" },
      { duration: "38s", id: "c3", name: "lint", status: "failed" },
      { id: "c4", name: "e2e", status: "pending" },
      { id: "c5", name: "deploy preview", status: "skipped" },
    ],
    headSha: "4f1c9e07b2d84a6e9c3f5a1b7d2e8c6f0a9b3d51",
    mergeable: "mergeable",
    number: 128,
    repository: "example/pantry",
    reviews: [
      { author: "rmoreau", id: "r1", state: "approved" },
      { author: "jlin", id: "r2", state: "changes-requested" },
      { author: "review-agent", id: "r3", state: "waiting" },
    ],
    state: "open",
    title: "Keep a recipe unchanged for zero servings",
    url: "https://code.example/example/pantry/pull/128",
  },
  runs: [
    {
      age: "3m",
      branch: "fix/scale-zero-servings",
      id: "run-3",
      jobs: [
        { duration: "1m 12s", id: "j1", name: "typecheck", status: "passed" },
        { duration: "2m 40s", id: "j2", name: "unit tests", status: "passed" },
        { duration: "38s", id: "j3", name: "lint", status: "failed" },
        { id: "j4", name: "e2e", status: "running" },
      ],
      name: "CI",
      status: "failed",
    },
    {
      age: "41m",
      branch: "fix/scale-zero-servings",
      id: "run-2",
      jobs: [
        { duration: "1m 08s", id: "j5", name: "typecheck", status: "passed" },
        { duration: "2m 51s", id: "j6", name: "unit tests", status: "passed" },
      ],
      name: "CI",
      status: "passed",
    },
    {
      age: "2h",
      branch: "main",
      id: "run-1",
      jobs: [
        { duration: "4m 02s", id: "j7", name: "nightly", status: "passed" },
      ],
      name: "Nightly",
      status: "passed",
    },
  ],
  terminal: {
    cwd: "~/pantry",
    lines: [
      { id: "t1", kind: "command", text: "pnpm test src/recipes" },
      { id: "t2", kind: "output", text: " RUN  src/recipes" },
      {
        id: "t3",
        kind: "output",
        text: " ✓ scale.test.ts > keeps a recipe for zero servings",
      },
      {
        id: "t4",
        kind: "error",
        text: " × scale.test.ts > rounds scaled amounts",
      },
      { id: "t5", kind: "output", text: "   expected 1.25 to be 1.3" },
      { id: "t6", kind: "output", text: " Tests  1 failed | 1 passed (2)" },
      { id: "t7", kind: "command", text: "git status --short" },
      { id: "t8", kind: "output", text: " M src/recipes/round.ts" },
      { id: "t9", kind: "output", text: " M src/recipes/scale.ts" },
      { id: "t10", kind: "output", text: "?? src/recipes/scale.test.ts" },
    ],
  },
};
