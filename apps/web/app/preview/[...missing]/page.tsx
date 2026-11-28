import { NotFoundPanel } from "../../../src/preview-shell/frame-pages";

/**
 * An address under `/preview` that no page matches: the frame stays around
 * it and the panel leads home. The root's 404 would render outside the frame.
 */
const PreviewUnknownPage = () => <NotFoundPanel homeHref="/preview" />;

export default PreviewUnknownPage;
