import { accounts, expect, read, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  expect(accounts().length > 0, "no enabled agent account");
  expect(read("doctor").ok, "a setup check fails");
});
