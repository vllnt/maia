import { H1, Link, P } from "@vllnt/ui";
import type { Metadata } from "next";

import { DocumentationNav } from "@/components/documentation-nav";
import { StatusBadge } from "@/components/status-badge";
import { documentationPages } from "@/lib/content-catalog";

export const metadata: Metadata = {
  description:
    "Public Maia OS documentation index. Concepts, getting started, Node, Protocol, SDK, CLI, and Product Surfaces with explicit status labels.",
  title: "Docs",
};

const DocumentationIndexPage = () => (
  <div className="flex flex-col gap-y-8">
    <DocumentationNav currentHref="/docs" />
    <section className="flex max-w-3xl flex-col gap-y-4">
      <H1>Docs</H1>
      <P>
        Public notes for Maia OS. They summarize repository authority. They do
        not replace <code>maia help --json</code>, component README files, the
        apps README CLI guide and roadmap, or accepted ADRs.
      </P>
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {documentationPages.map((page) => (
          <li className="flex flex-col gap-y-2 py-4" key={page.href}>
            <Link href={page.href}>{page.title}</Link>
            <P>{page.summary}</P>
          </li>
        ))}
      </ul>
      <P>
        Status labels used here: <StatusBadge status="implemented" />{" "}
        <StatusBadge status="source-implemented candidate" />{" "}
        <StatusBadge status="planned" /> <StatusBadge status="unsupported" />{" "}
        <StatusBadge status="deprecated" />
      </P>
    </section>
  </div>
);

export default DocumentationIndexPage;
