import { DocumentSiblingNav } from "@vllnt/ui";
import type { ReactNode } from "react";

import {
  type DocumentationPage,
  documentationSibling,
} from "@/lib/content-catalog";
import {
  createDocumentationStructuredData,
  serializeStructuredData,
} from "@/lib/structured-data";

import { DocumentationNav } from "./documentation-nav";

type DocumentationArticleProperties = {
  readonly children: ReactNode;
  readonly slug: DocumentationPage["slug"];
};

export const DocumentationArticle = ({
  children,
  slug,
}: DocumentationArticleProperties) => {
  const { next, previous } = documentationSibling(slug);
  const structuredData = createDocumentationStructuredData(slug);
  return (
    <div className="flex flex-col gap-y-10">
      <DocumentationNav currentHref={`/docs/${slug}`} />
      <script
        dangerouslySetInnerHTML={{
          __html: serializeStructuredData(structuredData),
        }}
        id="documentation-structured-data"
        type="application/ld+json"
      />
      <article className="docs-prose flex max-w-3xl flex-col gap-y-4">
        <p className="section-kicker">Maia OS documentation</p>
        {children}
      </article>
      <DocumentSiblingNav
        labels={{ next: "Next", previous: "Previous" }}
        {...(next === undefined
          ? {}
          : { next: { href: next.href, title: next.title } })}
        {...(previous === undefined
          ? {}
          : { previous: { href: previous.href, title: previous.title } })}
      />
    </div>
  );
};
