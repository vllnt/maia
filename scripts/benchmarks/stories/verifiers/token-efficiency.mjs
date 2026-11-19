import {
  doneSessions,
  expect,
  fixture,
  latestTurn,
  verify,
} from "../verify.mjs";

verify(import.meta.url, () => {
  fixture();
  doneSessions(1).forEach((s) => {
    const tokens = latestTurn(s).tokenUsage?.totalTokens ?? 0;
    expect(tokens > 0, `${s.id} reports no token usage`);
  });
});
