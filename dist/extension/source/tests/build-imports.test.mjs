import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {copyRuntimeModules} from "../scripts/build/runtime.mjs";
import { checkRelativeImports, findModuleSpecifiers } from "../scripts/build-imports.mjs";

test("imports are read from syntax and ignore comments and string contents", () => {
  const source = `
    // import "./comment.js";
    const note = "export { value } from './string.js'";
    import { first } from "./first.js";
    export { second } from "./second.js";
    const lazy = import("./lazy.js");
  `;
  assert.deepEqual(findModuleSpecifiers(source, "app.js"), ["./first.js", "./second.js", "./lazy.js"]);
});

test("worker resources relative to import.meta.url must exist inside the distribution", async t => {
  const directory = await mkdtemp(join(tmpdir(), "harvest-worker-imports-"));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const importer = join(directory, "entry.js");
  await writeFile(importer, 'new Worker(new URL("./worker.js", import.meta.url), {type: "module"});');
  await assert.rejects(checkRelativeImports([importer], directory), /import先が配布物にありません/);
  await writeFile(join(directory, "worker.js"), "");
  await checkRelativeImports([importer], directory);
  await writeFile(importer, 'new Worker(new URL("../outside.js", import.meta.url));');
  await assert.rejects(checkRelativeImports([importer], directory), /配布物の外/);
  assert.deepEqual(findModuleSpecifiers('new URL("./page", location.href)', "entry.js"), []);
});

test("missing relative import targets are rejected", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "harvest-build-imports-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "app"));
  const importer = join(directory, "app", "index.js");
  await writeFile(importer, 'import "./missing.js";\n');
  await assert.rejects(checkRelativeImports([importer], directory), /import先が配布物にありません/);
});

test("変換不要なコンパイル結果は作業領域内で移動し、両方の入口の内容と配置を保つ", async t => {
  const root = await mkdtemp(join(tmpdir(), "harvest-runtime-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const input = join(root, ".compiled", "extension");
  await mkdir(input, {recursive: true});
  const entries = [
    ["app.js", join("app", "index.js"), '// "harvest-vendor-mediabunny"\r\nexport const name = "画面";\r\n'],
    ["background.js", "background.js", "export const background = true;\n"],
  ];
  for (const [file, , code] of entries) await writeFile(join(input, file), code);
  await copyRuntimeModules(root);
  for (const [file, destination, code] of entries) {
    assert.deepEqual(await readFile(join(root, destination)), Buffer.from(code));
    await assert.rejects(readFile(join(input, file)), {code: "ENOENT"});
  }
});

test("Mediabunny imports resolve across callers and quoting without touching unrelated text", async t => {
  const root = await mkdtemp(join(tmpdir(), "harvest-vendor-imports-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const input = join(root, ".compiled", "extension");
  const examples = ["workers/audio-codec.js", "workers/mp4-codec.js", "workers/youtube-mux.js",
    "media/original-media-validation.js", "other/nested/module.js"];
  const note = '// import "harvest-vendor-mediabunny";\nconst name = "harvest-vendor-mediabunny";\n';
  const code = note + "import {Input} from 'harvest-vendor-mediabunny';\n"
    + 'export {Output} from "harvest-vendor-mediabunny";\n'
    + "const lazy = import('harvest-vendor-mediabunny');";
  for (const name of examples) {
    await mkdir(join(input, name, ".."), {recursive: true});
    await writeFile(join(input, name), code);
  }
  await copyRuntimeModules(root);
  const vendor = join(root, "app", "vendor", "mediabunny");
  await mkdir(vendor, {recursive: true});
  await writeFile(join(vendor, "index.js"), "");
  for (const name of examples) {
    const file = join(root, "app", name);
    const output = await readFile(file, "utf8");
    const target = (name.startsWith("other/") ? "../../" : "../") + "vendor/mediabunny/index.js";
    assert.ok(output.startsWith(note));
    assert.deepEqual(findModuleSpecifiers(output, file), [target, target, target]);
    await checkRelativeImports([file], root);
  }
  const bad = join(root, "app", "missed.js");
  await writeFile(bad, code);
  await assert.rejects(checkRelativeImports([bad], root), /missed\.js.*harvest-vendor-mediabunny/);
});
