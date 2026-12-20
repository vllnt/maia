import { describe, expect, it } from "vitest";

import { extensionFindings } from "./findings.js";

const folder = "extensions/maia/board";
const views = ["views/board.json"];
const manifest = { id: "maia.board", views };
const files = [
  "extension.json",
  "extension.test.ts",
  "views/board.json",
  "views/board.test.ts",
];

const findings = (
  change: Partial<{
    readonly files: readonly string[];
    readonly folder: string;
    readonly manifest: unknown;
  }>,
) => extensionFindings({ files, folder, manifest, ...change });

const misnamed = (view: string) =>
  `${folder}/extension.json: declares the view ${JSON.stringify(view)}; name a .json file in the extension's folder other than extension.json`;

describe("an extension folder's findings", () => {
  it("are none for a folder that holds what it declares", () => {
    expect(findings({})).toEqual([]);
  });

  it("name an undeclared file and the manifest to list it in", () => {
    expect(findings({ files: [...files, "views/extra.ts"] })).toEqual([
      `${folder}/views/extra.ts: is not declared; list it under "views" in ${folder}/extension.json, or remove it`,
    ]);
  });

  it("name a missing test, view or manifest test, each with its fix", () => {
    expect(findings({ files: ["extension.json"] })).toEqual([
      `${folder}/extension.test.ts: is missing; add the test of extension.json`,
      `${folder}/views/board.json: is missing; add it, or remove it from "views" in extension.json`,
      `${folder}/views/board.test.ts: is missing; add the test of views/board.json beside it`,
    ]);
  });

  it("refuse a view that is not a .json file, or that is the manifest in any case", () => {
    ["views/board", "extension.json", "Extension.json"].forEach((view) => {
      expect(
        findings({
          files: ["extension.json", "extension.test.ts"],
          manifest: { id: "maia.board", views: [view] },
        }),
      ).toEqual([misnamed(view)]);
    });
  });

  it("stop at a missing or malformed manifest, before the files are compared", () => {
    expect(findings({ files: files.slice(1) })).toEqual([
      `${folder}/extension.json: is missing; add it with the extension's id and the views it declares`,
    ]);
    [undefined, "{", [], 1].forEach((decoded) => {
      expect(findings({ manifest: decoded })).toEqual([
        `${folder}/extension.json: is not a JSON object; declare its id and views`,
      ]);
    });
    expect(findings({ manifest: { id: "board", views } })).toEqual([
      `${folder}/extension.json: names id "board"; name it "maia.board"`,
    ]);
    [[], [1]].forEach((declared) => {
      expect(
        findings({
          manifest: { id: "maia.board", views: declared },
        }),
      ).toEqual([
        `${folder}/extension.json: declares no views; list each view file under "views"`,
      ]);
    });
  });

  it("read a folder with trailing slashes as the same folder", () => {
    expect(findings({ folder: `${folder}/` })).toEqual([]);
    expect(findings({ folder: `/${folder}${"/".repeat(20_000)}` })).toEqual([]);
    expect(
      findings({ files: [...files, "views/extra.ts"], folder: `${folder}//` }),
    ).toEqual([
      `${folder}/views/extra.ts: is not declared; list it under "views" in ${folder}/extension.json, or remove it`,
    ]);
  });

  it("take the id from the folder's last two names, wherever the checkout sits", () => {
    expect(findings({ folder: `/checkout/${folder}` })).toEqual([]);
    expect(findings({ folder: "/checkout/extensions/example/demo" })).toEqual([
      `/checkout/extensions/example/demo/extension.json: names id "maia.board"; name it "example.demo"`,
    ]);
  });
});
