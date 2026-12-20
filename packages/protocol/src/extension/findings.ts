/**
 * The layout rule of a static extension: its folder,
 * `extensions/<publisher>/<name>/`, holds its manifest, the manifest's test,
 * each view the manifest declares and each view's test beside it, and no
 * other file. The manifest names the extension `<publisher>.<name>`. This
 * file imports nothing, so the repository's lint policy reads the same rule
 * from source before any build.
 */

/** The manifest's file name, in the extension's folder. */
const MANIFEST_FILE = "extension.json";
const MANIFEST_TEST = "extension.test.ts";

/**
 * An extension's id, `<publisher>.<name>`: each name is letters, digits, `_`
 * and `-`, as its folder's name is.
 */
export const EXTENSION_ID = /^[\w-]+\.[\w-]+$/u;

/**
 * A view is a `.json` file in the extension's own folder, never its manifest
 * in any case: a case-insensitive file system keeps one of the two.
 */
export const isViewPath = (view: string): boolean =>
  view.toLowerCase() !== MANIFEST_FILE &&
  /^(?:[\w-]+\/)*[\w-]+\.json$/u.test(view);

const testOf = (view: string): string => view.replace(/\.[^./]+$/u, ".test.ts");

type ViewsRead =
  { readonly problem: string } | { readonly views: readonly string[] };

/** The views a manifest declares, or why it declares none. */
const viewsOf = (manifest: unknown, id: string): ViewsRead => {
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest)
  )
    return { problem: `is not a JSON object; declare its id and views` };
  const named: unknown = Reflect.get(manifest, "id");
  const views: unknown = Reflect.get(manifest, "views");
  if (named !== id)
    return { problem: `names id ${JSON.stringify(named)}; name it "${id}"` };
  if (
    !Array.isArray(views) ||
    views.length === 0 ||
    !views.every((view) => typeof view === "string")
  )
    return { problem: `declares no views; list each view file under "views"` };
  const misnamed = views.find((view) => !isViewPath(view));
  return misnamed === undefined
    ? { views }
    : {
        problem: `declares the view ${JSON.stringify(misnamed)}; name a .json file in the extension's folder other than ${MANIFEST_FILE}`,
      };
};

/** One extension folder as its files, folder path and manifest show it. */
type ExtensionFolder = {
  /** Every file under the folder, relative to it, `/`-separated. */
  readonly files: readonly string[];
  /**
   * The folder, `extensions/<publisher>/<name>`, with or without trailing
   * slashes; its last two names give the id.
   */
  readonly folder: string;
  /**
   * The decoded `extension.json`; any value but an object, such as
   * `undefined` for text that is not JSON, reads as a malformed manifest.
   */
  readonly manifest: unknown;
};

/**
 * The folder without its trailing slashes. It reads the names once, as a
 * pattern anchored at the end would rescan a long run of slashes.
 */
const withoutTrailingSlashes = (folder: string): string => {
  const names = folder.split("/");
  return names
    .slice(0, names.findLastIndex((name) => name !== "") + 1)
    .join("/");
};

/** Each file the manifest declares, with the fix for its absence. */
const declaredFiles = (views: readonly string[]): ReadonlyMap<string, string> =>
  new Map<string, string>([
    [MANIFEST_FILE, ""],
    [MANIFEST_TEST, `add the test of ${MANIFEST_FILE}`],
    ...views.flatMap((view): readonly (readonly [string, string])[] => [
      [view, `add it, or remove it from "views" in ${MANIFEST_FILE}`],
      [testOf(view), `add the test of ${view} beside it`],
    ]),
  ]);

/**
 * What one extension folder holds that its manifest does not declare, and
 * what the manifest declares that the folder lacks, each with its fix, in
 * file order; none for a folder that holds what it declares.
 */
export const extensionFindings = ({
  files,
  folder,
  manifest,
}: ExtensionFolder): readonly string[] => {
  const root = withoutTrailingSlashes(folder);
  const at = (file: string): string => `${root}/${file}`;
  if (!files.includes(MANIFEST_FILE))
    return [
      `${at(MANIFEST_FILE)}: is missing; add it with the extension's id and the views it declares`,
    ];
  const [publisher = "", name = ""] = root.split("/").slice(-2);
  const read = viewsOf(manifest, `${publisher}.${name}`);
  if ("problem" in read) return [`${at(MANIFEST_FILE)}: ${read.problem}`];
  const declared = declaredFiles(read.views);
  return [
    ...files
      .filter((file) => !declared.has(file))
      .map(
        (file) =>
          `${at(file)}: is not declared; list it under "views" in ${at(MANIFEST_FILE)}, or remove it`,
      ),
    ...[...declared]
      .filter(([file]) => !files.includes(file))
      .map(([file, fix]) => `${at(file)}: is missing; ${fix}`),
  ];
};
