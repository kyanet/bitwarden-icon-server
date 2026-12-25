import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchSiteIcon } from "../lambda/fetch-icon";

const HOST = "login.example.com";
const START = new URL("https://www.example.com/favicon.ico");

/** URL ごとの応答を返す fetch。呼ばれた URL を記録する */
function site(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetcher = (async (url: URL, init: RequestInit) => {
    asked.push(url.href);
    assert.equal(init.redirect, "manual");
    const page = pages[url.href];
    if (page == null) throw new TypeError("fetch failed");
    return page();
  }) as unknown as typeof fetch;
  return { asked, get: (max = 100) => fetchSiteIcon(HOST, START, max, fetcher) };
}
const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } });

test("同じ登録ドメインの中なら、転送先まで取りに行く", async () => {
  const { get, asked } = site({
    [START.href]: redirect("//static.example.com/i.png"),
    "https://static.example.com/i.png": () => new Response("icon"),
  });
  assert.equal(Buffer.from((await get())!).toString(), "icon");
  assert.equal(asked.length, 2);
});

test("別のドメインや内部のアドレスへの転送には従わない", async () => {
  for (const location of [
    "https://other.example/favicon.ico",
    "http://127.0.0.1:9001/2018-06-01/runtime/invocation/next",
    "http://169.254.169.254/latest/meta-data/",
    "https://www.example.com:8443/favicon.ico",
    "file:///etc/passwd",
  ]) {
    const { get, asked } = site({ [START.href]: redirect(location) });
    assert.equal(await get(), null, location);
    assert.deepEqual(asked, [START.href]);
  }
});

test("転送の繰り返し、エラー、通信の失敗では null を返す", async () => {
  const loop = site({ [START.href]: redirect(START.href) });
  assert.equal(await loop.get(), null);
  assert.equal(loop.asked.length, 6);
  assert.equal(await site({ [START.href]: () => new Response("x", { status: 404 }) }).get(), null);
  assert.equal(await site({}).get(), null);
});

test("上限より大きければ途中でやめる", async () => {
  const { get } = site({ [START.href]: () => new Response("a".repeat(11)) });
  assert.equal(await get(10), null);
  assert.equal((await get(11))!.length, 11);
});
