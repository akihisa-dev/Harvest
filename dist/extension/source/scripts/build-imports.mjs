import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import ts from "typescript";
import {moduleReferences} from "./lib/module-references.mjs";
import { dirname, relative, resolve, sep } from "node:path";

export function findModuleSpecifiers(source, fileName) {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return moduleReferences(sourceFile)
    .filter(reference => reference.kind !== "type" && reference.specifier !== null)
    .map(reference => reference.specifier);
}

export function resolveMediabunny(source, importer, outputRoot) {
  const file = ts.createSourceFile(importer, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const target = resolve(outputRoot, "app/vendor/mediabunny/index.js");
  const path = relative(dirname(importer), target).split(sep).join("/");
  const specifier = path.startsWith(".") ? path : "./" + path;
  // Replace only syntax nodes, from the end to preserve earlier offsets.
  for (const ref of moduleReferences(file).reverse()) {
    if (ref.specifier !== "harvest-vendor-mediabunny" || !["module", "dynamic"].includes(ref.kind)) continue;
    source = source.slice(0, ref.node.getStart(file)) + JSON.stringify(specifier) + source.slice(ref.node.end);
  }
  return source;
}

export async function checkRelativeImports(runtimeFiles, outputRoot) {
  for (const importer of runtimeFiles) {
    const source = await readFile(importer, "utf8");
    for (const specifier of findModuleSpecifiers(source, importer)) {
      assert.ok(!specifier.startsWith("harvest-vendor-"), relative(outputRoot, importer) + "に未解決の同梱モジュールがあります: " + specifier);
      if (!specifier.startsWith(".")) continue;
      const target = resolve(dirname(importer), specifier);
      const withinOutput = relative(outputRoot, target);
      assert.ok(withinOutput && !withinOutput.startsWith(".."), `${relative(outputRoot, importer)}のimportが配布物の外を参照しています: ${specifier}`);
      await access(target).catch(() => {
        assert.fail(`${relative(outputRoot, importer)}のimport先が配布物にありません: ${specifier}`);
      });
    }
  }
}
