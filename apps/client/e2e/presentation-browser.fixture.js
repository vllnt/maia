/** @typedef {{ id: string; revision: string }} PresentationFixtureResource */
/** @param {readonly PresentationFixtureResource[]} items */
const presentationFixtureSpec = (items) => ({
  elements: {
    directory: {
      children: items.map((_, index) => `workspace_${String(index)}`),
      props: {},
      type: "WorkspaceDirectory",
    },
    ...Object.fromEntries(
      items.map((item, index) => [
        `workspace_${String(index)}`,
        {
          children: [],
          props: { containerId: item.id, revision: item.revision },
          type: "WorkspaceReference",
        },
      ]),
    ),
  },
  root: "directory",
});
/** @param {string} method @param {Readonly<Record<string, unknown>>} parameters @param {readonly PresentationFixtureResource[]} items */
const presentationFixtureResult = (method, parameters, items) => {
  const catalog =
    /** @type {{catalogDigest: string; catalogVersion: string}} */ (
      Reflect.get(globalThis, "__PRESENTATION_CATALOG__")
    );
  const common = {
    ...catalog,
    authority: "operator-local",
    method,
    releaseQualified: false,
  };
  if (method === "presentation.catalog.show")
    return {
      ...common,
      actions: [],
      components: ["WorkspaceDirectory", "WorkspaceReference"],
    };
  return {
    ...common,
    generation: parameters.generation,
    nodeInstanceId: "instance_synthetic",
    resources: { items, method: "container.list" },
    spec: presentationFixtureSpec(items),
    viewId: parameters.viewId,
  };
};
Reflect.set(globalThis, "__PRESENTATION_FIXTURE__", presentationFixtureResult);
