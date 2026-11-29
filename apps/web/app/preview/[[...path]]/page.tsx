import { RenderedPathProvider } from "../../../src/preview-shell/navigation";
import { PreviewApp } from "../../../src/screens";

type PreviewParameters = {
  readonly params: Promise<{ readonly path?: readonly string[] }>;
};

/**
 * The build renders `/preview` alone, and every deep `/preview/*` address
 * gets that one page: the export's host serves its `index.html` for it
 * (README "Static export"), and the standalone server rewrites it to
 * `/preview` (`next.config.ts`). No other path renders, so the server keeps
 * one cached page, not one per address an id or a stranger names.
 */
export const generateStaticParams = () => [{ path: [] }];

export const dynamicParams = false;

/** Every `/preview` screen: the client reads the address (`src/screens`). */
const PreviewPage = async ({ params }: PreviewParameters) => {
  const { path = [] } = await params;
  return (
    <RenderedPathProvider
      path={["/preview", ...path.map((part) => encodeURIComponent(part))].join(
        "/",
      )}
    >
      <PreviewApp />
    </RenderedPathProvider>
  );
};

export default PreviewPage;
