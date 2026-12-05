import type { DatabaseSync } from "node:sqlite";

/**
 * The models this account's provider refused: each model a Session on the
 * account named whose last word on the account is a turn that failed with
 * `model_rejected`. A completed turn on the model that ends after the
 * refusal clears it; another failure proves nothing either way, so it
 * neither clears nor counts. "Last" is by the time a turn ended; in a tie
 * the refusal wins, as a message merged into a running turn completes,
 * with no response, while the turn it joined is still running. Then queue
 * order. A vendor CLI's own list can name models its provider does
 * not serve (Codex adds its built-in models to what the provider lists),
 * so a refusal is the evidence; the turn records hold it.
 */
export const readRefusedModels = (
  database: DatabaseSync,
  connectionId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT model FROM (
         SELECT binding.model AS model, turn.state AS state,
           ROW_NUMBER() OVER (
             PARTITION BY binding.model
             ORDER BY turn.updated_at DESC, turn.state = 'failed' DESC,
               turn.sequence DESC
           ) AS latest
         FROM session_executor_bindings AS binding
         JOIN session_turns AS turn ON turn.session_id = binding.session_id
         WHERE binding.connection_id = ? AND binding.model IS NOT NULL
           AND (turn.state = 'completed' OR (turn.state = 'failed'
             AND turn.failure_code = 'model_rejected'))
       )
       WHERE latest = 1 AND state = 'failed'
       ORDER BY model`,
    )
    .all(connectionId)
    .flatMap((row) => (typeof row.model === "string" ? [row.model] : []));
