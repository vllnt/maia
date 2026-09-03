import { H2, Link, P } from "@vllnt/ui";

import { FoundationPipeline } from "./foundation-pipeline";

export const HomeFoundation = () => (
  <section
    aria-labelledby="architecture-title"
    className="home-section scroll-mt-24"
    id="architecture"
  >
    <div className="home-section__intro">
      <H2 id="architecture-title">One operational chain</H2>
      <P className="max-w-3xl text-muted-foreground">
        Work moves from the node through the versioned protocol and @maiaos/sdk
        to the JSON-first CLI, then into a qualified scenario. Each step links
        to its repository-backed documentation. Read the{" "}
        <Link href="/docs/concepts">ownership model</Link>.
      </P>
    </div>
    <FoundationPipeline />
  </section>
);
