// Writes dist/styles.css: the generated token properties, the panel's own CSS,
// then each feature area's CSS (src/features/<area>/<area>.css) in name order.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { URL } from "node:url";

import { tokensCss } from "../dist/styles/index.js";

const features = new URL("../src/features/", import.meta.url);
const sheets = [
  new URL("../src/styles/panel.css", import.meta.url),
  ...readdirSync(features, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .toSorted()
    .map((name) => new URL(`${name}/${name}.css`, features))
    .filter((sheet) => existsSync(sheet)),
];
writeFileSync(
  new URL("../dist/styles.css", import.meta.url),
  [tokensCss, ...sheets.map((sheet) => readFileSync(sheet, "utf8"))].join("\n"),
);
