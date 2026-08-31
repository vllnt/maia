const TURN_SOURCE_CANDIDATE_TEST_AUTHORITY = Symbol(
  "maia.node.turn-source-candidate.test-authority",
);

export const hasTurnSourceCandidateTestAuthority = (
  authority: unknown,
): authority is typeof TURN_SOURCE_CANDIDATE_TEST_AUTHORITY =>
  authority === TURN_SOURCE_CANDIDATE_TEST_AUTHORITY;

export const withTurnSourceCandidateTestAuthority = <TValue>(
  use: (authority: unknown) => TValue,
): TValue => use(TURN_SOURCE_CANDIDATE_TEST_AUTHORITY);
