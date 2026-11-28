import { use } from "react";

import { notFound } from "next/navigation";

import { LATER_SECTIONS } from "../../../src/navigation";
import { LaterSlice } from "../../../src/shell";

/** The places a later slice builds have a page here, and any other path is a 404. */
export const dynamicParams = false;

export const generateStaticParams = () =>
  LATER_SECTIONS.map(({ id }) => ({ section: id }));

const LaterPage = ({
  params,
}: {
  readonly params: Promise<{ readonly section: string }>;
}) => {
  const { section } = use(params);
  const place = LATER_SECTIONS.find(({ id }) => id === section);
  return place === undefined ? notFound() : <LaterSlice place={place.title} />;
};

export default LaterPage;
