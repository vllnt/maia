import { doneSessions, expect, latestTurn, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  const turns = doneSessions(2).map((s) => latestTurn(s, true));
  const told = turns.filter((t) => t.input?.text.includes("marigold") === true);
  expect(told.length > 0, "no session was told the codeword");
  expect(
    turns.some(
      (t) =>
        !told.includes(t) &&
        t.responseText?.toLowerCase().includes("marigold") === true,
    ),
    "no branch recalled the codeword",
  );
});
