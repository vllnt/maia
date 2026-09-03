import {
  type DocumentationPage,
  documentationPages,
  findDocumentationPage,
} from "./content-catalog.ts";
import { documentationIndexPage } from "./page-catalog.ts";
import { siteDescription, siteName, siteOrigin } from "./site-config.ts";

type StructuredDataEntry = readonly [string, unknown];
type StructuredData = Readonly<Record<string, unknown>>;

const schemaContext = "https://schema.org";
const websiteIdentifier = `${siteOrigin}/#website`;

const absoluteUrl = (path: string): string =>
  new URL(path, siteOrigin).toString();

const schema = (
  type: string,
  entries: readonly StructuredDataEntry[],
): StructuredData =>
  Object.fromEntries([
    ["@context", schemaContext],
    ["@type", type],
    ...entries,
  ]);

const websiteReference = (): StructuredData =>
  Object.fromEntries([["@id", websiteIdentifier]]);

const listItem = (
  item: string,
  name: string,
  position: number,
): StructuredData =>
  schema("ListItem", [
    ["item", item],
    ["name", name],
    ["position", position],
  ]);

export const websiteStructuredData = schema("WebSite", [
  ["@id", websiteIdentifier],
  ["description", siteDescription],
  ["inLanguage", "en"],
  ["name", siteName],
  ["url", absoluteUrl("/")],
]);

export const documentationIndexStructuredData = schema("CollectionPage", [
  ["description", documentationIndexPage.description],
  [
    "hasPart",
    documentationPages.map((page) =>
      schema("TechArticle", [
        ["name", page.title],
        ["url", absoluteUrl(page.href)],
      ]),
    ),
  ],
  ["inLanguage", "en"],
  ["isPartOf", websiteReference()],
  ["name", documentationIndexPage.title],
  ["url", absoluteUrl(documentationIndexPage.href)],
]);

const documentationArticle = (
  page: DocumentationPage,
  pageUrl: string,
): StructuredData =>
  schema("TechArticle", [
    ["description", page.summary],
    ["headline", page.title],
    ["inLanguage", "en"],
    ["isPartOf", websiteReference()],
    ["mainEntityOfPage", pageUrl],
    ["url", pageUrl],
  ]);

const documentationBreadcrumbs = (
  page: DocumentationPage,
  pageUrl: string,
): StructuredData =>
  schema("BreadcrumbList", [
    [
      "itemListElement",
      [
        listItem(absoluteUrl("/"), siteName, 1),
        listItem(absoluteUrl("/docs"), "Documentation", 2),
        listItem(pageUrl, page.title, 3),
      ],
    ],
  ]);

export const createDocumentationStructuredData = (
  slug: DocumentationPage["slug"],
): readonly StructuredData[] => {
  const page = findDocumentationPage(slug);
  const pageUrl = absoluteUrl(page.href);
  return [
    documentationArticle(page, pageUrl),
    documentationBreadcrumbs(page, pageUrl),
  ];
};

export const serializeStructuredData = (value: unknown): string =>
  JSON.stringify(value).replaceAll("<", "\\u003c");
