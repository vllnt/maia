"use client";

import { createContext, type ReactNode, use } from "react";

import { changeSlot } from "../../node-flow";
import type {
  LinkRequest,
  LinksReader,
  ProjectRead,
  ProjectRequest,
} from "../model";

/** A Project change the settings ask for and the live shell carries out. */
export const projectChange = changeSlot<ProjectRequest>(
  "This page is not connected to a Node, so it cannot change the Project.",
);

/** Reads one Project's settings; the live shell passes the one that asks the Node. */
type ProjectReader = (projectId: string) => ProjectRead;

const ReaderContext = createContext<ProjectReader | undefined>(undefined);

const NO_NODE: ProjectRead = {
  status: "failed",
  text: "This page is not connected to a Node, so it cannot read the Project's settings.",
};
const useNoReader: ProjectReader = () => NO_NODE;

/** Gives Project Settings its read of the Node. */
export const ProjectReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: ProjectReader;
}) => <ReaderContext value={reader}>{children}</ReaderContext>;

/** The nearest provider's read of one Project; outside the live shell, why there is none. */
export const useProjectRead = (projectId: string): ProjectRead =>
  (use(ReaderContext) ?? useNoReader)(projectId);

/** A link change the Links section asks for and the live shell carries out on the machine it names. */
export const projectLinkChange = changeSlot<LinkRequest>(
  "This page is not connected to a Node, so it cannot change the Project's links.",
);

const LinksContext = createContext<LinksReader | undefined>(undefined);

const NO_LINKS: LinksReader = {
  useLinks: () => ({
    status: "failed",
    text: "This page is not connected to a Node, so it cannot read the Project's links.",
  }),
  useSuggestions: () => [],
};

/** Gives the Links section its reads of every machine's Node. */
export const LinksReaderProvider = ({
  children,
  reader,
}: {
  readonly children: ReactNode;
  readonly reader?: LinksReader;
}) => <LinksContext value={reader}>{children}</LinksContext>;

/** The nearest provider's link reads; outside the live shell, why there are none. */
export const useLinksReader = (): LinksReader => use(LinksContext) ?? NO_LINKS;
