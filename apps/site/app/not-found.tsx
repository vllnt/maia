import { Button, H1, Link, P } from "@vllnt/ui";
import type { Metadata } from "next";

export const metadata: Metadata = {
  robots: { follow: true, index: false },
  title: "Not found",
};

const NotFoundPage = () => (
  <section className="flex max-w-xl flex-col gap-y-4">
    <H1>Page not found</H1>
    <P>
      That route is not part of this public presentation. The documentation
      index lists the pages that exist.
    </P>
    <Button asChild>
      <Link href="/docs">Open the docs index</Link>
    </Button>
  </section>
);

export default NotFoundPage;
