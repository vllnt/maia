import type { InstalledHarnessListResult } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import {
  formatRows,
  type NodeResultPresenter,
  tab,
  writeNodeResult,
} from "../../command-line/emit/index.js";
import {
  parseOptions,
  requirePositionals,
} from "../../command-line/input/index.js";

import {
  type ExecutorsContext,
  type ExecutorsEffect,
  unavailable,
} from "./executors.js";

/** One row per harness CLI of the Node's catalog; `--json` is the Node's result unchanged. */
const INSTALLED: NodeResultPresenter<
  InstalledHarnessListResult,
  { readonly command: string; readonly result: InstalledHarnessListResult }
> = {
  toResult: (value) => ({ command: value.method, result: value }),
  toText: ({ result }) =>
    formatRows(
      result.items,
      (item) =>
        tab([item.harnessId, item.status, item.detected ? "-" : item.reason]),
      { empty: "", headers: ["HARNESS", "STATUS", "REASON"] },
    ),
};

/** `maia executors detect`: the harness CLIs the Node's machine has, found or not. */
export const runExecutorsDetect = (
  tokens: readonly string[],
  context: ExecutorsContext,
): ExecutorsEffect => {
  requirePositionals(parseOptions(tokens, new Set()).positionals, 0);
  return Effect.map(
    context.dependencies.listInstalledHarnesses?.() ?? unavailable(),
    (result) => writeNodeResult(result, context, INSTALLED),
  );
};
