import assert from "node:assert/strict";
import {access, mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import test from "node:test";
import {launchBrowser, pagesForFile, startServer, temporaryDirectory} from "./support/browser.mjs";
import {resourcesFor} from "./support/resources.mjs";
import {extensionFile, serveExtension} from "./support/extension-files.mjs";

test("Chrome setup failure releases an already listening server and its temporary files", async t => {
  const directory = await temporaryDirectory(t, join(tmpdir(), "harvest-harness-"));
  const server = await startServer(t, (_request, response) => response.end("fixture"));
  await assert.rejects(launchBrowser(t, {executablePath: join(directory, "missing-browser")}));
  await resourcesFor(t).close();
  assert.equal(server.listening, false);
  await assert.rejects(access(directory), {code: "ENOENT"});
});

test("shared fixture serving uses correct module MIME types and confines paths to its root", async t => {
  const root = await temporaryDirectory(t, join(tmpdir(), "harvest-fixture-server-"));
  await mkdir(join(root, "app"));
  await writeFile(join(root, "app/index.js"), "export const fixture = true;");
  const {origin} = await serveExtension(t, {root});
  const response = await fetch(`${origin}/app/index.js`);
  assert.equal(response.headers.get("content-type"), "text/javascript");
  assert.equal(await response.text(), "export const fixture = true;");
  assert.equal((await fetch(`${origin}/missing.js`)).status, 404);
  await assert.rejects(extensionFile("/%2e%2e/outside.js", root), /Outside extension root/);
});

const openPage = pagesForFile();

test("Chromeを共用してもCookieはページごとに分離し、作成途中で失敗した領域も閉じる", async t => {
  const first = await openPage(t), second = await openPage(t);
  const browser = first.context().browser();
  assert.equal(second.context().browser(), browser);
  await first.context().addCookies([{url: "https://example.test/", name: "fixture", value: "one"}]);
  assert.equal((await first.context().cookies()).length, 1);
  assert.deepEqual(await second.context().cookies(), []);

  const create = browser.newContext.bind(browser);
  t.mock.method(browser, "newContext", async options => {
    const context = await create(options);
    t.mock.method(context, "newPage", () => { throw new Error("failed page"); });
    return context;
  }, {times: 1});
  await assert.rejects(openPage(t), /failed page/);
  await resourcesFor(t).close();
  assert.deepEqual(browser.contexts(), []);
});

test("Chromeの切断は検査失敗として通知し、次のページは別のプロセスで開く", async t => {
  const previous = {after(hook) { this.cleanup = hook; }};
  const first = await openPage(previous);
  const browser = first.context().browser();
  await browser.close();
  await assert.rejects(previous.cleanup(), error =>
    error.errors.some(failure => /Chromeとの接続/.test(failure.message)));
  const next = await openPage(t);
  assert.notEqual(next.context().browser(), browser);
  assert.equal(await next.title(), "");
});
