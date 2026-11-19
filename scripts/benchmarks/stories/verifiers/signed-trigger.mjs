import { unsupported, verify } from "../verify.mjs";

verify(import.meta.url, () => {
  unsupported("inbound triggers have no command yet (B5)");
});
