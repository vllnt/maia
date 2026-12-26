import { FileSystem } from "effect";

type Replaceable = Pick<
  FileSystem.File,
  "sync" | "truncate" | "write" | "writeAll"
>;

/**
 * A file handle that forwards to `file` and replaces the methods in
 * `replaced`. A handle from the Node file system keeps its methods on a class,
 * so a spread would lose them.
 */
export const withHandleMethods = (
  file: FileSystem.File,
  replaced: Partial<Replaceable>,
): FileSystem.File => ({
  [FileSystem.FileTypeId]: FileSystem.FileTypeId,
  read: (buffer) => file.read(buffer),
  readAlloc: (size) => file.readAlloc(size),
  seek: (offset, from) => file.seek(offset, from),
  stat: file.stat,
  sync: file.sync,
  truncate: (length) => file.truncate(length),
  write: (buffer) => file.write(buffer),
  writeAll: (buffer) => file.writeAll(buffer),
  ...replaced,
});
