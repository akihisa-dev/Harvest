import path from "node:path";

export function isChildFile(directory, file, paths = path) {
  const relative = paths.relative(directory, file);
  return relative !== "" && !paths.isAbsolute(relative) && relative.split(paths.sep)[0] !== "..";
}
