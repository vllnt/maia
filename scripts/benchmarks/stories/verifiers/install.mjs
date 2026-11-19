import { expect, read, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  const { name, version } = read("version");
  expect(name === "maia" && /^\d+\.\d+\.\d+/u.test(version), "no version");
});
