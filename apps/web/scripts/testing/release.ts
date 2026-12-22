import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { RELEASE_FILE, SERVER_FILE } from "../serve/units/index.ts";

/** An unpacked release in `directory`: its release file and the server the unit runs. */
export const makeRelease = async (
  directory: string,
  version: string,
): Promise<string> => {
  await mkdir(join(directory, SERVER_FILE, ".."), { recursive: true });
  await writeFile(
    join(directory, RELEASE_FILE),
    `${JSON.stringify({ version })}\n`,
  );
  await writeFile(join(directory, SERVER_FILE), "// server\n");
  return directory;
};
