import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { replaceArchiveAfterValidation } from "../scripts/archive-transaction.mjs";

async function createTemporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), "harvest-archive-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("validation failure preserves the previous archive and removes the temporary file", async (t) => {
  const directory = await createTemporaryDirectory(t);
  const outputPath = join(directory, "Harvest-extension.zip");
  await writeFile(outputPath, "previous archive");

  await assert.rejects(
    replaceArchiveAfterValidation(outputPath, {
      createArchive: (temporaryPath) => writeFile(temporaryPath, "invalid archive"),
      validateArchive: async () => { throw new Error("archive validation failed"); }
    }),
    /archive validation failed/
  );

  assert.equal(await readFile(outputPath, "utf8"), "previous archive");
  assert.deepEqual(await readdir(directory), ["Harvest-extension.zip"]);
});

test("validated archive replaces the previous archive", async (t) => {
  const directory = await createTemporaryDirectory(t);
  const outputPath = join(directory, "Harvest-extension.zip");
  await writeFile(outputPath, "previous archive");

  await replaceArchiveAfterValidation(outputPath, {
    createArchive: (temporaryPath) => writeFile(temporaryPath, "validated archive"),
    validateArchive: async (temporaryPath) => {
      assert.equal(await readFile(temporaryPath, "utf8"), "validated archive");
    }
  });

  assert.equal(await readFile(outputPath, "utf8"), "validated archive");
  assert.deepEqual(await readdir(directory), ["Harvest-extension.zip"]);
});

// Windows runs this as part of verification. Other platforms can opt in with PowerShell Core.
if (process.platform === "win32" || process.env.HARVEST_TEST_WINDOWS_ZIP === "1") {
  test("Windows ZIP validation checks file contents and the exact file list before replacement", async t => {
    const directory = await createTemporaryDirectory(t);
    const source = join(directory, "extension");
    await mkdir(source);
    await writeFile(join(source, "manifest.json"), '{"version":"1.2.3"}');
    await writeFile(join(source, "Thumbs.db"), "excluded");
    const output = join(directory, "Harvest-extension.zip");
    const run = (path, ...args) => execFileSync(process.platform === "win32" ? "powershell.exe" : "pwsh",
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", "scripts/windows-zip.ps1",
        "-SourceDirectory", source, "-ArchivePath", path, ...args], {stdio: "pipe"});
    const validateArchive = path => run(path, "-ValidateOnly");
    run(output);
    validateArchive(output);
    const original = await readFile(output);
    assert.equal(original.readUInt32LE(0), 0x04034b50);
    assert.equal(original.readUInt16LE(8), 8);
    const start = 30 + original.readUInt16LE(26) + original.readUInt16LE(28);
    const corrupted = Buffer.from(original);
    corrupted[start] |= 0x06; // Reserved DEFLATE block type. The central directory remains intact.
    await assert.rejects(replaceArchiveAfterValidation(output, {
      createArchive: path => writeFile(path, corrupted), validateArchive,
    }));
    assert.deepEqual(await readFile(output), original);
    await writeFile(join(source, "manifest.json"), '{"version":"1.2.4"}');
    assert.throws(() => validateArchive(output), /ZIP file content mismatch/);
    await writeFile(join(source, "manifest.json"), '{"version":"1.2.3"}');
    await writeFile(join(source, "missing.js"), "additional input");
    assert.throws(() => validateArchive(output), /Missing ZIP entries/);
    assert.deepEqual(await readFile(output), original);
  });
}
