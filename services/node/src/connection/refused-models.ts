import type { DatabaseSync } from "node:sqlite";

/**
 * The models this account's provider refused: each model a Session on the
 * account named whose latest ended turn failed with `model_rejected`. A later
 * turn on the same model that completes clears it, so a model the provider
 * starts to serve comes back. A vendor CLI's own list can name models its
 * provider does not serve (Codex adds its built-in presets to what the
 * provider lists), so a refusal is the evidence; the turn records hold it.
 */
export const readRefusedModels = (
  database: DatabaseSync,
  connectionId: string,
): readonly string[] =>
  database
    .prepare(
      `SELECT model FROM (
         SELECT binding.model AS model, turn.failure_code AS failureCode,
           ROW_NUMBER() OVER (
             PARTITION BY binding.model ORDER BY turn.sequence DESC
           ) AS latest
         FROM session_executor_bindings AS binding
         JOIN session_turns AS turn ON turn.session_id = binding.session_id
         WHERE binding.connection_id = ? AND binding.model IS NOT NULL
           AND turn.state IN ('completed', 'failed')
       )
       WHERE latest = 1 AND failureCode = 'model_rejected'
       ORDER BY model`,
    )
    .all(connectionId)
    .flatMap((row) => (typeof row.model === "string" ? [row.model] : []));
