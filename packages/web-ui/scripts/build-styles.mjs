// Writes dist/styles.css: the generated token properties, then the panel's own CSS.
import { readFileSync, writeFileSync } from "node:fs";

import { tokensCss } from "../dist/styles/index.js";

const panel = readFileSync(
  new URL("../src/styles/panel.css", import.meta.url),
  "utf8",
);
writeFileSync(
  new URL("../dist/styles.css", import.meta.url),
  `${tokensCss}\n${panel}`,
);
