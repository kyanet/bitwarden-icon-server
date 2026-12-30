import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createHandler,
  type Dependencies,
  type IconSource,
  type LogEntry,
  MAX_ANONYMOUS_ICON_BYTES,
  type RegisterEvent,
} from "../lambda/handler";
import { detectImageType, isHostname, isPublicHostname, isSameSiteUrl, MAX_ICON_BYTES } from "../lambda/validate";

const KEY = "test-key-0123456789abcdef";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ICON_URL = "https://www.example.com/favicon.ico";

interface Options {
  official?: boolean | Error;
  key?: string | null;
  fetched?: Uint8Array | null;
  saveResult?: "registered" | "updated" | "exists";
}

function setup(options: Options = {}) {
  const calls: string[] = [];
  const logs: LogEntry[] = [];
  const saved: { host: string; body: Buffer; contentType: string; source: IconSource }[] = [];
  const deps: Dependencies = {
    log: (entry) => void logs.push(entry),
    getKey: async () => (options.key === undefined ? KEY : options.key),
    officialHasIcon: async () => {
      calls.push("official");
      if (options.official instanceof Error) throw options.official;
      return options.official ?? false;
    },
    fetchIcon: async (host, url, maxBytes) => {
      calls.push(`fetch ${host} ${url} ${maxBytes}`);
      return options.fetched === undefined ? PNG : options.fetched;
    },
    save: async (host, body, contentType, source) => {
      saved.push({ host, body: Buffer.from(body), contentType, source });
      return options.saveResult ?? "registered";
    },
  };
  return { handler: createHandler(deps), calls, saved, logs };
}

/** 鍵なし: favicon の URL だけを送る */
const anonymous = (over: Partial<RegisterEvent> = {}): RegisterEvent => ({
  headers: {},
  pathParameters: { host: "login.example.com" },
  body: JSON.stringify({ icon: ICON_URL }),
  isBase64Encoded: false,
  ...over,
});
/** 鍵あり: 画像そのものを送る */
const keyed = (over: Partial<RegisterEvent> = {}): RegisterEvent => ({
  headers: { authorization: `Bearer ${KEY}` },
  pathParameters: { host: "login.example.com" },
  body: PNG.toString("base64"),
  isBase64Encoded: true,
  ...over,
});

test("鍵なしなら、サーバーが取得した画像を登録する", async () => {
  const { handler, calls, saved } = setup({ key: null });
  assert.equal((await handler(anonymous())).statusCode, 201);
  assert.deepEqual(calls, [
    `fetch login.example.com ${ICON_URL} ${MAX_ANONYMOUS_ICON_BYTES}`,
    "official",
  ]);
  assert.deepEqual(saved, [
    { host: "login.example.com", body: PNG, contentType: "image/png", source: "auto" },
  ]);
});

test("鍵なしでは、画像そのものも icon フィールドの登録も受け付けない", async () => {
  const { handler, saved } = setup();
  assert.equal((await handler(keyed({ headers: {} }))).statusCode, 400);
  const custom = anonymous({ queryStringParameters: { kind: "custom" } });
  assert.equal((await handler(custom)).statusCode, 401);
  assert.deepEqual(saved, []);
});

test("鍵なしでは、そのサイト以外の URL や favicon 以外を取りに行かない", async () => {
  const { handler, calls } = setup();
  for (const body of [
    undefined,
    "",
    "null",
    "{}",
    '{"icon":1}',
    ...[
      "https://other.example/favicon.ico",
      "https://example.com.other.example/favicon.ico",
      "https://www.example.com/logout",
      "https://www.example.com/favicon.ico?x=1",
      "https://www.example.com:8443/favicon.ico",
      "https://user:pass@www.example.com/favicon.ico",
      "http://127.0.0.1/favicon.ico",
      "file:///favicon.ico",
    ].map((icon) => JSON.stringify({ icon })),
  ]) {
    assert.equal((await handler(anonymous({ body }))).statusCode, 400, body);
  }
  assert.deepEqual(calls, []);
});

test("鍵なしで取得した中身が画像でなければ登録しない", async () => {
  const html = setup({ fetched: Buffer.from("<html></html>") });
  assert.equal((await html.handler(anonymous())).statusCode, 415);
  const missing = setup({ fetched: null });
  assert.equal((await missing.handler(anonymous())).statusCode, 422);
  assert.deepEqual([...html.saved, ...missing.saved], []);
});

test("鍵ありなら、送られた画像を種別つきで登録する", async () => {
  for (const [query, source] of [
    [undefined, "auto"],
    [{ kind: "auto" }, "auto"],
    [{ kind: "custom" }, "custom"],
  ] as const) {
    const { handler, calls, saved } = setup();
    assert.equal((await handler(keyed({ queryStringParameters: query }))).statusCode, 201);
    assert.deepEqual(calls, ["official"]);
    assert.deepEqual(saved, [
      { host: "login.example.com", body: PNG, contentType: "image/png", source },
    ]);
  }
});

test("公式にあるホストは、鍵の有無にかかわらず登録しない", async () => {
  const { handler, saved } = setup({ official: true });
  assert.equal((await handler(keyed())).body, '{"result":"official"}');
  assert.equal((await handler(anonymous())).body, '{"result":"official"}');
  assert.deepEqual(saved, []);
});

test("公式が答えられないとき、icon フィールドの画像だけは登録する", async () => {
  const { handler, saved } = setup({ official: new Error("503") });
  await assert.rejects(handler(keyed()));
  await assert.rejects(handler(anonymous()));
  assert.equal(saved.length, 0);
  const custom = keyed({ queryStringParameters: { kind: "custom" } });
  assert.equal((await handler(custom)).statusCode, 201);
  assert.equal(saved[0].source, "custom");
});

test("LAN の中のホストは、鍵ありの icon フィールドの画像だけを、公式に問い合わせずに登録する", async () => {
  for (const host of ["10.1.1.2", "nas.local", "router.home.arpa"]) {
    const { handler, calls, saved } = setup();
    const over = { pathParameters: { host } };
    const custom = { ...over, queryStringParameters: { kind: "custom" } };
    assert.equal((await handler(anonymous(over))).statusCode, 400);
    assert.equal((await handler(anonymous(custom))).statusCode, 400);
    assert.equal((await handler(keyed(over))).statusCode, 400);
    assert.equal(saved.length, 0);
    assert.equal((await handler(keyed(custom))).statusCode, 201);
    assert.deepEqual(calls, []);
    assert.equal(saved[0].host, host);
  }
});

test("結果をホスト名つきで記録し、鍵と URL は記録しない", async () => {
  const { handler, logs } = setup();
  await handler(anonymous());
  await handler(keyed({ queryStringParameters: { kind: "custom" } }));
  await handler(keyed({ headers: { authorization: "Bearer wrong-key" } }));
  await handler(keyed({ pathParameters: { host: "../x\n" } }));
  const host = "login.example.com";
  assert.deepEqual(logs, [
    { host, kind: "auto", withKey: false, result: "registered" },
    { host, kind: "custom", withKey: true, result: "registered" },
    { host, kind: "auto", withKey: true, result: "unauthorized" },
    { host: null, kind: "auto", withKey: true, result: "invalid-host" },
  ]);
  const failing = setup({ official: new Error("503") });
  await assert.rejects(failing.handler(anonymous()));
  assert.equal(failing.logs[0].result, "error");
});

test("登録済み、置き換えの結果を返す", async () => {
  for (const saveResult of ["exists", "updated"] as const) {
    const response = await setup({ saveResult }).handler(keyed());
    assert.deepEqual([response.statusCode, response.body], [200, `{"result":"${saveResult}"}`]);
  }
});

test("鍵が違えば、鍵なしとして扱わずに断る", async () => {
  for (const authorization of ["", KEY, "Bearer ", "Bearer wrong", `Basic ${KEY}`]) {
    const { handler, calls } = setup();
    assert.equal((await handler(keyed({ headers: { authorization } }))).statusCode, 401);
    assert.deepEqual(calls, []);
  }
});

test("鍵が未登録、または短すぎれば、鍵ありの登録はできない", async () => {
  assert.equal((await setup({ key: null }).handler(keyed())).statusCode, 401);
  const short = keyed({ headers: { authorization: "Bearer short" } });
  assert.equal((await setup({ key: "short" }).handler(short)).statusCode, 401);
});

test("ホスト名、種別、大きさ、形式が不正なら断る", async () => {
  const { handler, calls } = setup();
  const status = async (over: Partial<RegisterEvent>) => (await handler(keyed(over))).statusCode;
  assert.equal(await status({ pathParameters: { host: "../x" } }), 400);
  assert.equal(await status({ pathParameters: undefined }), 400);
  assert.equal(await status({ queryStringParameters: { kind: "other" } }), 400);
  const large = Buffer.concat([PNG, Buffer.alloc(MAX_ICON_BYTES)]);
  assert.equal(await status({ body: large.toString("base64") }), 413);
  assert.equal(await status({ body: "<html></html>", isBase64Encoded: false }), 415);
  assert.equal(await status({ body: undefined }), 415);
  assert.deepEqual(calls, []);
});

test("共用のドメインでは、他の利用者のサイトを同じサイトとみなさない", () => {
  const same = (url: string, host: string) => isSameSiteUrl(new URL(url), host);
  assert.ok(same("https://example.co.jp/favicon.ico", "login.example.co.jp"));
  assert.ok(!same("https://other.co.jp/favicon.ico", "login.example.co.jp"));
  assert.ok(!same("https://someone.github.io/favicon.ico", "another.github.io"));
});

test("公開のホスト名だけを受け付ける", () => {
  for (const host of ["example.com", "a.b-c.example.co.jp", "xn--wgv71a119e.jp", "a_b.example.com"]) {
    assert.ok(isPublicHostname(host), host);
  }
  for (const host of [
    "",
    "localhost",
    "192.168.1.10",
    "nas.local",
    "router.lan",
    "x.home.arpa",
    "example.com:8443",
    "Example.com",
    "example.com.",
    "-a.example.com",
    "a..example.com",
    "日本語.jp",
    "example.com/x",
    `${"a".repeat(64)}.com`,
  ]) {
    assert.ok(!isPublicHostname(host), host);
  }
});

test("S3 の別の場所を指せる名前は、LAN の中のホストとしても受け付けない", () => {
  for (const host of ["", "nas", "..", "../x", "a/b.local", "10.1.1.2:8080", "[::1]", "NAS.local"]) {
    assert.ok(!isHostname(host), host);
  }
});

test("画像の形式を中身から判定し、SVG は受け付けない", () => {
  assert.equal(detectImageType(PNG), "image/png");
  assert.equal(detectImageType(Buffer.from([0, 0, 1, 0, 1, 0])), "image/x-icon");
  assert.equal(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(detectImageType(Buffer.from("GIF89a")), "image/gif");
  assert.equal(detectImageType(Buffer.from("RIFF0000WEBPVP8 ")), "image/webp");
  const bmp = Buffer.alloc(60);
  bmp.write("BM");
  bmp.writeUInt32LE(60, 2);
  assert.equal(detectImageType(bmp), "image/bmp");
  assert.equal(detectImageType(Buffer.from("BM で始まるだけの、画像ではない文章です")), null);
  assert.equal(detectImageType(Buffer.from("RIFF0000WAVEfmt ")), null);
  assert.equal(detectImageType(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), null);
});
