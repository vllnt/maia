import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";

/**
 * Each extension holds what its `extension.json` declares and no more: the
 * manifest, its test, each view it names and each view's test beside it
 * (extensions/README.md). The lint policy runs this over the working tree.
 */

const container = "extensions";
const manifestFile = "extension.json";
const manifestTest = "extension.test.ts";

/** @param {string} view */
const testOf = (view) => view.replace(/\.[^./]+$/u, ".test.ts");

/**
 * A view is a `.json` file in the extension's own folder, never its
 * manifest in any case: a case-insensitive file system holds one of them.
 * @param {string} view
 */
const isViewPath = (view) =>
  view.toLowerCase() !== manifestFile &&
  /^(?:[\w-]+\/)*[\w-]+\.json$/u.test(view);

/** The package's dot folders, dependencies and coverage report. @param {string} name */
const isSkipped = (name) =>
  name.startsWith(".") || name === "coverage" || name === "node_modules";

/** @param {string} text @returns {unknown} */
const parsed = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

/**
 * The views a manifest declares, or why it declares none.
 * @param {string} text @param {string} id
 * @returns {Readonly<{ problem: string } | { views: ReadonlyArray<string> }>}
 */
const viewsOf = (text, id) => {
  const manifest = parsed(text);
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest)
  )
    return { problem: `is not a JSON object; declare its id and views` };
  const { id: named, views } =
    /** @type {{ id?: unknown; views?: unknown }} */ (manifest);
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
        problem: `declares the view ${JSON.stringify(misnamed)}; name a .json file in the extension's folder other than ${manifestFile}`,
      };
};

/**
 * What one extension folder holds that its manifest does not declare, and
 * what the manifest declares that the folder lacks, each with its fix.
 * `manifest` holds the text of `extension.json`, which `files` lists when
 * the folder has one.
 * @param {Readonly<{ files: ReadonlyArray<string>; folder: string; manifest: string }>} extension
 * @returns {ReadonlyArray<string>}
 */
export const extensionFindings = ({ files, folder, manifest }) => {
  const at = (/** @type {string} */ file) => posix.join(folder, file);
  if (!files.includes(manifestFile))
    return [
      `${at(manifestFile)}: is missing; add it with the extension's id and the views it declares`,
    ];
  const id = folder.split("/").slice(1).join(".");
  const read = viewsOf(manifest, id);
  if ("problem" in read) return [`${at(manifestFile)}: ${read.problem}`];
  /** @type {ReadonlyArray<readonly [string, string]>} each declared file, with the fix for its absence */
  const viewFiles = read.views.flatMap((view) => [
    [view, `add it, or remove it from "views" in ${manifestFile}`],
    [testOf(view), `add the test of ${view} beside it`],
  ]);
  const declared = new Map([
    [manifestFile, ""],
    [manifestTest, `add the test of ${manifestFile}`],
    ...viewFiles,
  ]);
  return [
    ...files
      .filter((file) => !declared.has(file))
      .map(
        (file) =>
          `${at(file)}: is not declared; list it under "views" in ${at(manifestFile)}, or remove it`,
      ),
    ...[...declared]
      .filter(([file]) => !files.includes(file))
      .map(([file, fix]) => `${at(file)}: is missing; ${fix}`),
  ];
};

/** @param {string} root @param {string} folder */
const entriesOf = (root, folder) =>
  readdirSync(join(root, folder), { withFileTypes: true })
    .filter((entry) => !isSkipped(entry.name))
    .toSorted((left, right) => left.name.localeCompare(right.name));

/** @param {string} root @param {string} folder */
const readManifest = (root, folder) => {
  const path = join(root, folder, manifestFile);
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

/** @param {string} root @param {string} folder */
const filesOf = (root, folder) =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(
        join(root, folder),
        join(entry.parentPath, entry.name),
      ).replaceAll("\\", "/"),
    )
    .toSorted();

/**
 * Every finding of every extension under `root`, and each file that sits
 * in a publisher's folder outside an extension.
 * @param {string} root
 * @returns {ReadonlyArray<string>}
 */
export const checkExtensionFiles = (root) =>
  existsSync(join(root, container))
    ? entriesOf(root, container)
        .filter((publisher) => publisher.isDirectory())
        .flatMap((publisher) =>
          entriesOf(root, `${container}/${publisher.name}`).flatMap((entry) => {
            const folder = `${container}/${publisher.name}/${entry.name}`;
            return entry.isDirectory()
              ? extensionFindings({
                  files: filesOf(root, folder),
                  folder,
                  manifest: readManifest(root, folder),
                })
              : [
                  `${folder}: sits outside an extension; move it into ${container}/${publisher.name}/<name>/`,
                ];
          }),
        )
    : [];
