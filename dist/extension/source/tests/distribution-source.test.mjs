import assert from "node:assert/strict";
import {readFile, readdir} from "node:fs/promises";
import test from "node:test";

test("配布物にライセンス、対応ソース、利用者向けの案内がある", async () => {
  const read = path => readFile(new URL(path, import.meta.url));
  const html = (await read("../dist/extension/app/index.html")).toString();
  assert.match(html, /href="legal\.html"/);
  assert.match((await read("../dist/extension/app/legal.html")).toString(), /\.\.\/LICENSE/);
  assert.deepEqual(await read("../dist/extension/LICENSE"), await read("../LICENSE"));
  assert.deepEqual(await read("../dist/extension/SOURCE.md"), await read("../SOURCE.md"));

  for (const directory of ["src/core", "src/extension", "scripts", "tests"]) {
    for (const file of await readdir(new URL(`../${directory}/`, import.meta.url), {recursive: true})) {
      if (!/\.(?:ts|mjs)$/.test(file)) continue;
      if (directory === "tests" && ["pre-push.test.mjs", "store-assets.test.mjs"].includes(file)) {
        await assert.rejects(read("../dist/extension/source/tests/" + file), {code: "ENOENT"});
        continue;
      }
      assert.deepEqual(await read(`../dist/extension/source/${directory}/${file}`), await read(`../${directory}/${file}`));
    }
  }
});
