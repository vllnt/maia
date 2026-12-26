import type { StoredSession } from "../projection/index.js";

export const savedToolsOf = ({ mcpServers, tools }: StoredSession) => ({
  ...(mcpServers === undefined ? {} : { mcpServers }),
  ...(tools === undefined ? {} : { tools }),
});
