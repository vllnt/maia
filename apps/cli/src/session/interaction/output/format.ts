import type {
  InteractionCancelResult,
  InteractionCreateResult,
  InteractionListResult,
  InteractionRespondResult,
  InteractionShowResult,
} from "@maiaos/sdk";

import { jsonLine } from "../../../command-line/emit/index.js";

export type InteractionResult =
  | InteractionCancelResult
  | InteractionCreateResult
  | InteractionListResult
  | InteractionRespondResult
  | InteractionShowResult;
export type CliInteractionResult = {
  readonly command: InteractionResult["method"];
  readonly result: InteractionResult;
};
export const isInteractionResult = (result: {
  readonly command: string;
}): result is CliInteractionResult => result.command.startsWith("interaction.");
// JSON encoding keeps literal bodies and multiline answers escaped on terminals.
export const formatInteractionResult = ({
  result,
}: CliInteractionResult): string =>
  `Recorded only; does not authorize any operation.\n${jsonLine(result)}`;
