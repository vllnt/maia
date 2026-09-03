import { Button, H2, H3, Link, P } from "@vllnt/ui";

import { siteRelease } from "@/lib/site-config";

const currentFoundation = [
  {
    description:
      "A loopback-first service boundary for durable state, policy, events, and receipts.",
    href: "/docs/node",
    linkLabel: "Read control node notes",
    title: "Control node",
  },
  {
    description:
      "Typed operation contracts and schemas shared by clients and the node.",
    href: "/docs/protocol",
    linkLabel: "Read protocol notes",
    title: "Protocol",
  },
  {
    description:
      "A transport-neutral product-client facade over the versioned protocol.",
    href: "/docs/sdk",
    linkLabel: "Read SDK notes",
    title: "SDK",
  },
  {
    description:
      "The first inspectable client surface, with classified JSON command discovery.",
    href: "/docs/cli",
    linkLabel: "Read CLI notes",
    title: "CLI",
  },
] as const;

export const HomeStatus = () => (
  <section
    aria-labelledby="status-title"
    className="home-section scroll-mt-24"
    id="status"
  >
    <div className="status-panel">
      <div className="flex flex-col gap-y-5">
        <p className="section-kicker">Current status</p>
        <H2 id="status-title">Built in public. Not released yet.</H2>
        <P className="max-w-2xl text-muted-foreground">
          {siteRelease.availability} Source presence is not a release claim.
          Installed <code>maia help --json</code> remains the classified command
          index for callable evidence.
        </P>
        <div className="flex flex-wrap gap-x-3 gap-y-3">
          <Button asChild>
            <Link href="/docs/getting-started">Explore the repository</Link>
          </Button>
          <Button asChild variant="outline">
            <Link href="/docs/cli">Review CLI status</Link>
          </Button>
        </div>
      </div>
      <ul className="status-panel__list">
        {currentFoundation.map((item) => (
          <li className="status-panel__item" key={item.title}>
            <div className="flex items-center justify-between gap-x-3">
              <H3 className="text-base">{item.title}</H3>
              <span className="status-panel__indicator">
                Source-implemented candidate
              </span>
            </div>
            <P className="text-sm text-muted-foreground">{item.description}</P>
            <Link className="text-sm" href={item.href}>
              {item.linkLabel}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  </section>
);
