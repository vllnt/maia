const EXECUTION_COMMAND_SOURCE_CANDIDATE_TEST_AUTHORITY = Symbol(
  "maia.node.execution-command-source-candidate.test-authority",
);

export const hasExecutionCommandSourceCandidateTestAuthority = (
  authority: unknown,
): authority is typeof EXECUTION_COMMAND_SOURCE_CANDIDATE_TEST_AUTHORITY =>
  authority === EXECUTION_COMMAND_SOURCE_CANDIDATE_TEST_AUTHORITY;

export const withExecutionCommandSourceCandidateTestAuthority = <TValue>(
  use: (authority: unknown) => TValue,
): TValue => use(EXECUTION_COMMAND_SOURCE_CANDIDATE_TEST_AUTHORITY);
