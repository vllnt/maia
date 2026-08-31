import { Button, H1, Lead, Link } from "@vllnt/ui";

import { siteTagline, sourceRepositoryUrl } from "@/lib/site-config";

export const HomeHero = () => (
  <section className="flex flex-col gap-y-6">
    <p className="font-mono text-sm text-muted-foreground">
      Open-source personal AI OS
    </p>
    <H1>Maia OS</H1>
    <Lead>{siteTagline}</Lead>
    <p className="max-w-2xl text-base leading-relaxed">
      One logical node is one brain and sovereignty domain. The JSON CLI is the
      current public client of the versioned protocol through @maiaos/sdk.
      Desktop, mobile, and web clients are planned or blocked source candidates
      and do not ship as product consumers today. Build is the planned complete
      user-facing ADE. Peer surfaces sit on that same node.
    </p>
    <div className="flex flex-wrap gap-3">
      <Button asChild>
        <Link href="/docs">Read the docs</Link>
      </Button>
      <Link external href={sourceRepositoryUrl}>
        View the source
      </Link>
    </div>
    <aside className="rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm leading-relaxed">
      Architecture-phase software. Installed <code>maia help --json</code> is
      source-callable current evidence, not the AGENTS implemented label and not
      product enablement. No public surface on this site is implemented.
    </aside>
  </section>
);
