/**
 * Worker Skills of coding Sessions. A JSON array of `{ name, digest }`: the
 * Skills the Session's latest launch injected, empty before its first. NULL
 * when the Project turned worker Skills off in `.maia/worktree.json` at
 * creation. Worktrees created before this migration get them at their next
 * launch.
 */
export const migrationFiftyFiveSql = `
ALTER TABLE session_worktrees ADD COLUMN worker_skills_json TEXT DEFAULT '[]'
  CHECK (
    worker_skills_json IS NULL OR (
      json_valid(worker_skills_json)
      AND json_type(worker_skills_json) = 'array'
      AND length(worker_skills_json) <= 4096
    )
  );
`;
