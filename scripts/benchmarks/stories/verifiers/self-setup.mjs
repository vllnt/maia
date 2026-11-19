import { expect, read, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  expect(read("doctor").ok, "a setup check fails");
  expect(read("project", "list").items.length > 0, "no project is registered");
});
