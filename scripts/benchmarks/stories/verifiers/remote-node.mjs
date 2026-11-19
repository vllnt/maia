import { expect, isDone, listing, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  const { items, nodes = [] } = listing();
  expect(
    nodes.length > 1 && nodes.every((n) => n.reachability === "reachable"),
    "a node did not answer",
  );
  expect(
    items.some((s) => s.node !== "local" && isDone(s)),
    "no remote session finished a turn",
  );
});
