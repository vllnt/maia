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
const refusedModelsSql = `SELECT model FROM (
  SELECT COALESCE(turn.requested_model, turn.model, legacy.model) AS model,
    turn.state AS state,
    ROW_NUMBER() OVER (
      PARTITION BY COALESCE(turn.requested_model, turn.model, legacy.model)
      ORDER BY turn.updated_at DESC, turn.state = 'failed' DESC,
        turn.sequence DESC
    ) AS latest
  FROM session_turns AS turn
  LEFT JOIN session_executor_bindings AS legacy
    ON turn.connection_id IS NULL
    AND turn.harness IS NULL
    AND turn.runtime_thread_id IS NULL
    AND turn.activation_command_id IS NULL
    AND legacy.session_id = turn.session_id
    AND legacy.sequence = 1
    AND NOT EXISTS (
      SELECT 1 FROM session_executor_bindings AS newer
      WHERE newer.session_id = turn.session_id AND newer.sequence > 1
    )
  WHERE COALESCE(turn.connection_id, legacy.connection_id) = ?
    AND COALESCE(turn.requested_model, turn.model, legacy.model) IS NOT NULL
    AND (turn.state = 'completed' OR (turn.state = 'failed'
      AND turn.failure_code = 'model_rejected'))
)
WHERE latest = 1 AND state = 'failed'
ORDER BY model`;

export const readRefusedModels = (
  database: DatabaseSync,
  connectionId: string,
): readonly string[] =>
  database
    .prepare(refusedModelsSql)
    .all(connectionId)
    .flatMap((row) => (typeof row.model === "string" ? [row.model] : []));
