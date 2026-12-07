import { sourceControlCheckoutKey } from "@maiaos/protocol";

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

/** The found repositories whose name, path or remote holds `query`, ignoring case; every one for an empty query. */
export const matchingRepositories = <
  TRepository extends {
    readonly name: string;
    readonly path: string;
    readonly remote?: { readonly host: string; readonly repository: string };
  },
>(
  repositories: readonly TRepository[],
  query: string,
): readonly TRepository[] => {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return repositories;
  return repositories.filter(({ name, path, remote }) =>
    [
      name,
      path,
      remote === undefined ? "" : `${remote.host}/${remote.repository}`,
    ]
      .join("\n")
      .toLowerCase()
      .includes(wanted),
  );
};

/** What adding the picked repositories does, in words: none, one, or the count and the first three names. */
export const addManyPreviewOf = (names: readonly string[]): string => {
  if (names.length === 0) return "Pick the repositories to add.";
  if (names.length === 1) return `Adds ${names[0] ?? ""} as a Project.`;
  const shown = names.slice(0, 3).join(", ");
  const more = names.length > 3 ? ` and ${String(names.length - 3)} more` : "";
  return `Adds ${String(names.length)} Projects: ${shown}${more}.`;
};

/**
 * Each GitHub repository with the folder of its checkout, when the Node
 * found one on its machine whose remote is that repository.
 */
export const withCheckouts = <
  TRepository extends { readonly host: string; readonly name: string },
>(
  repositories: readonly TRepository[],
  found: readonly {
    readonly path: string;
    readonly remote?: { readonly host: string; readonly repository: string };
  }[],
): readonly (TRepository & { readonly path?: string })[] => {
  const folders = new Map(
    found.flatMap(({ path, remote }) =>
      remote === undefined
        ? []
        : [
            [
              sourceControlCheckoutKey(remote.host, remote.repository),
              path,
            ] as const,
          ],
    ),
  );
  return repositories.map((repository) => {
    const path = folders.get(
      sourceControlCheckoutKey(repository.host, repository.name),
    );
    return path === undefined ? repository : { ...repository, path };
  });
};
