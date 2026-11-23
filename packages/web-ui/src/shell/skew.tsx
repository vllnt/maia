import { Effect } from "effect";

import { launchEffect } from "../host/index.js";

const reloadPage = Effect.sync(() => {
  window.location.reload();
});

/**
 * Shown when the Node refuses this page's protocol version: the page and the
 * Node no longer match, and a reload loads the page the Node serves now.
 */
export const SkewNotice = () => (
  <section className="notice notice-skew" data-state="skew">
    <h1>Reload to update</h1>
    <p>
      This page and the Node no longer speak the same version. Reload the page
      to load the version the Node serves now.
    </p>
    <button
      onClick={() => {
        launchEffect(reloadPage);
      }}
      type="button"
    >
      Reload now
    </button>
  </section>
);
