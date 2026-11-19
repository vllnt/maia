import { expect, run, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  expect(run(["version"]).missing, "the maia command is still installed");
});
