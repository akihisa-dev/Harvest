import {after} from "node:test";
import {mkdtemp, rm} from "node:fs/promises";
import {createServer} from "node:http";
import {chromium} from "playwright";
import {ResourceScope, resourcesFor} from "./resources.mjs";

export async function temporaryDirectory(t, prefix) {
  return resourcesFor(t).acquire(() => mkdtemp(prefix), directory => rm(directory, {recursive: true, force: true}));
}

function acquireBrowser(scope, options) {
  return scope.acquire(
    () => chromium.launch({channel: "chrome", headless: true, ...options}), browser => browser.close());
}

export async function launchBrowser(t, options = {}) {
  return acquireBrowser(resourcesFor(t), options);
}

// Call once at file scope. Each page gets a new context owned by its test.
export function pagesForFile() {
  const file = new ResourceScope();
  after(() => file.close());
  let opening;
  return async (t, options) => {
    const context = await resourcesFor(t).acquire(async () => {
      if (!opening) {
        opening = acquireBrowser(file);
        const reset = () => { opening = undefined; };
        opening.then(browser => browser.once("disconnected", reset), reset);
      }
      return (await opening).newContext(options);
    }, async context => {
      const browser = context.browser();
      try { await context.close(); }
      catch (error) { await browser.close(); throw error; }
      if (!browser.isConnected()) throw new Error("テスト中にChromeとの接続が切れました。");
    });
    return context.newPage();
  };
}

export async function launchExtensionContext(t, profile, options = {}) {
  return resourcesFor(t).acquire(() => chromium.launchPersistentContext(profile, {
    channel: "chrome", headless: true, ignoreDefaultArgs: ["--disable-extensions"],
    args: ["--enable-unsafe-extension-debugging", "--disable-background-networking", "--no-first-run"],
    ...options,
  }), context => context.close());
}

export async function startServer(t, handler) {
  const server = createServer(handler);
  resourcesFor(t).defer(() => new Promise((resolve, reject) => {
    server.close(error => error && error.code !== "ERR_SERVER_NOT_RUNNING" ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
  return server;
}
