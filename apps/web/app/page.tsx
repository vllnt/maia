import { RenderedPathProvider } from "../src/preview-shell/navigation";
import { RootEntry } from "../src/screens";

/**
 * `/` opens the shell at `/preview` on the client. This page becomes the
 * static export's `index.html`, which a host serves for an address that
 * names no file (the desktop shell does), so it renders the shell's tree
 * for any `/preview` address.
 */
const Root = () => (
  <RenderedPathProvider path="/">
    <RootEntry />
  </RenderedPathProvider>
);

export default Root;
