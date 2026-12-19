import fs from "fs";
import path from "path";

export async function getFolderSize(rootPath) {
  const pendingDirs = [rootPath];
  let total = 0;

  while (pendingDirs.length > 0) {
    const currentDir = pendingDirs.pop();
    let entries;
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (currentDir === rootPath) {
        throw error;
      }
      continue;
    }

    pendingDirs.push(...entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(currentDir, entry.name)));
    const sizes = await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map((entry) => fs.promises.stat(path.join(currentDir, entry.name)).then((stats) => stats.size, () => 0))
    );
    total += sizes.reduce((sum, size) => sum + size, 0);
  }

  return total;
}
