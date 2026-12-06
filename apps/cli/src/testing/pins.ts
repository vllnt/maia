import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Checks a list against its pin file in `src`: the entries sorted, one per
 * line. Two changes that add different entries touch different lines, so
 * they merge without a conflict, where a count or a digest of the list made
 * every change edit the same line. `pnpm pins:write` rewrites every pin file;
 * review its diff as part of the change.
 */
export const assertPinned = (
  context: TestContext,
  entries: readonly string[],
  file: string,
): void => {
  const path = fileURLToPath(new URL(`../../src/${file}`, import.meta.url));
  try {
    context.assert.fileSnapshot(`${entries.toSorted().join("\n")}\n`, path, {
      serializers: [String],
    });
  } catch (error) {
    assert.fail(
      `src/${file} no longer matches: run 'pnpm pins:write' at the repository root, then review the file's diff.\n${error instanceof Error ? error.message : String(error)}`,
    );
  }
};
