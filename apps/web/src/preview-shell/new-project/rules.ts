/**
 * The longest folder path the Node takes for a Project, in characters
 * (`MAX_PATH_CHARACTERS` of the protocol's local path).
 */
export const MAX_PROJECT_PATH_CHARACTERS = 4096;

/** What the person asks the Node to register: a repository's folder and the Project's name. */
export type ProjectDraft = {
  readonly name: string;
  readonly path: string;
};

/** The last part of a path, as a Project's default name: `/code/web/` gives `web`. */
export const nameOfPath = (path: string): string =>
  path.split("/").findLast((part) => part !== "") ?? "";

/**
 * Why a folder path cannot go to the Node yet, in words; none for an empty
 * field (nothing to say yet) and for a path the Node may take. The Node
 * still checks that the folder exists and holds a Git repository.
 */
export const pathProblemOf = (path: string): string | undefined => {
  const trimmed = path.trim();
  if (trimmed === "") return undefined;
  if (!trimmed.startsWith("/"))
    return "Enter an absolute path, starting with /.";
  if (trimmed.length > MAX_PROJECT_PATH_CHARACTERS)
    return "That path is longer than the Node takes.";
  return undefined;
};

/**
 * What the form sends, or none while the path is empty or has a problem:
 * the trimmed path, and the name the person typed, else the folder's.
 */
export const draftOf = (
  path: string,
  name: string,
): ProjectDraft | undefined => {
  const trimmed = path.trim();
  if (trimmed === "" || pathProblemOf(trimmed) !== undefined) return undefined;
  const shown = name.trim() === "" ? nameOfPath(trimmed) : name.trim();
  return shown === "" ? undefined : { name: shown, path: trimmed };
};
