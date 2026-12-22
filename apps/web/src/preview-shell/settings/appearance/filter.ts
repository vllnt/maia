import type { SectionGroup } from "../catalog";

/**
 * The groups whose sections match a filter, by title or description, case
 * and accents aside; a group with no match leaves the list. An empty filter
 * keeps every group.
 */
export const filterSectionGroups = (
  groups: readonly SectionGroup[],
  query: string,
): readonly SectionGroup[] => {
  const needle = fold(query.trim());
  if (needle === "") return groups;
  return groups
    .map((group) => ({
      ...group,
      sections: group.sections.filter(
        ({ description, title }) =>
          fold(title).includes(needle) || fold(description).includes(needle),
      ),
    }))
    .filter(({ sections }) => sections.length > 0);
};

const fold = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/\p{Diacritic}/gu, "")
    .toLowerCase();
