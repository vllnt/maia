import { H1, Link, P } from "@vllnt/ui";
import type { Metadata } from "next";

import { DocumentationNav } from "@/components/documentation-nav";
import { StatusBadge } from "@/components/status-badge";
import { documentationPages } from "@/lib/content-catalog";
import { documentationIndexPage } from "@/lib/page-catalog";
import { createPageMetadata } from "@/lib/site-metadata";
import {
  documentationIndexStructuredData,
  serializeStructuredData,
} from "@/lib/structured-data";

export const metadata: Metadata = createPageMetadata({
  description: documentationIndexPage.description,
  path: documentationIndexPage.href,
  title: documentationIndexPage.title,
});

const DocumentationIndexPage = () => (
  <div className="flex flex-col gap-y-10">
    <DocumentationNav currentHref="/docs" />
    <script
      dangerouslySetInnerHTML={{
        __html: serializeStructuredData(documentationIndexStructuredData),
      }}
      id="documentation-index-structured-data"
      type="application/ld+json"
    />
    <section className="flex max-w-3xl flex-col gap-y-5">
      <p className="section-kicker">Public reference</p>
      <H1>Documentation</H1>
      <P className="text-lg text-muted-foreground">
        Understand Maia OS from its authority model outward. These public notes
        summarize repository evidence; component READMEs, accepted architecture,
        and classified <code>maia help --json</code> remain authoritative.
      </P>
      <ul className="mt-3 grid gap-y-3 sm:grid-cols-2 sm:gap-x-3">
        {documentationPages.map((page) => (
          <li
            className="flex flex-col gap-y-2 rounded-lg border border-border bg-card p-5"
            key={page.href}
          >
            <Link className="font-semibold" href={page.href}>
              {page.title}
            </Link>
            <P className="text-sm text-muted-foreground">{page.summary}</P>
          </li>
        ))}
      </ul>
      <P className="mt-4">
        Status labels used here: <StatusBadge status="implemented" />{" "}
        <StatusBadge status="source-implemented candidate" />{" "}
        <StatusBadge status="planned" /> <StatusBadge status="unsupported" />{" "}
        <StatusBadge status="deprecated" />
      </P>
    </section>
  </div>
);

export default DocumentationIndexPage;
