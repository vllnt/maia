import { DocumentSiblingNav } from "@vllnt/ui";
import type { ReactNode } from "react";

import {
  type DocumentationPage,
  documentationSibling,
} from "@/lib/content-catalog";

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
  return (
    <div className="flex flex-col gap-y-8">
      <DocumentationNav currentHref={`/docs/${slug}`} />
      <article className="docs-prose flex max-w-3xl flex-col gap-y-4">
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
