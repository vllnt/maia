import type { Metadata } from "next";
import { notFound } from "next/navigation";

import {
  MOVED_IDS,
  movedOf,
  SECTION_IDS,
  sectionOf,
} from "../../../../src/preview-shell/settings";
import {
  LiveSectionView,
  MovedSection,
} from "../../../../src/preview-shell/settings/sections";

type SectionParameters = {
  readonly params: Promise<{ readonly section: string }>;
};

/** Sections with a route of their own beside this one; prerendering them here too would build the address twice. */
const OWN_ROUTES: ReadonlySet<string> = new Set(["machines"]);

/**
 * The build prerenders the catalog's sections, except those with their own
 * route, and the old sections' addresses, which move on to their new home.
 * Any other address renders on demand to the Settings not-found
 * inside the shell, still with a 404 (a prerender sends nothing before it
 * ends); without dynamic params it fell through to Next's bare 404 page.
 */
export const generateStaticParams = () =>
  [...SECTION_IDS, ...MOVED_IDS]
    .filter((section) => !OWN_ROUTES.has(section))
    .map((section) => ({ section }));

export const generateMetadata = async ({
  params,
}: SectionParameters): Promise<Metadata> => {
  const { section } = await params;
  const entry = sectionOf(section);
  return entry === undefined
    ? {}
    : { description: entry.description, title: entry.title };
};

const SectionRoute = async ({ params }: SectionParameters) => {
  const { section } = await params;
  const entry = sectionOf(section);
  if (entry !== undefined) return <LiveSectionView id={entry.id} />;
  const moved = movedOf(section);
  if (moved === undefined) notFound();
  return <MovedSection to={moved} />;
};

export default SectionRoute;
