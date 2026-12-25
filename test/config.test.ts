import assert from "node:assert/strict";
import { test } from "node:test";

import { readConfig } from "../lib/config";

const ACCOUNT = { ICON_AWS_ACCOUNT_ID: "111111111111" };

test("アカウントだけで動き、独自ドメインは省略できる", () => {
  assert.deepEqual(readConfig({ ...ACCOUNT, ICON_DOMAIN_NAME: "", ICON_AWS_REGION: "" }), {
    env: { account: "111111111111", region: "ap-northeast-1" },
    registerConcurrency: 2,
    domain: undefined,
  });
});

test("独自ドメインと同時実行数を読む", () => {
  const { domain, registerConcurrency } = readConfig({
    ...ACCOUNT,
    ICON_DOMAIN_NAME: "icons.example.com",
    ICON_CERTIFICATE_ARN: "arn",
    ICON_HOSTED_ZONE_ID: "Z1",
    ICON_HOSTED_ZONE_NAME: "example.com",
    ICON_REGISTER_CONCURRENCY: "none",
  });
  assert.deepEqual(domain, {
    name: "icons.example.com",
    certificateArn: "arn",
    hostedZone: { hostedZoneId: "Z1", zoneName: "example.com" },
  });
  assert.equal(registerConcurrency, undefined);
});

test("足りない値や、おかしな値なら止める", () => {
  assert.throws(() => readConfig({}), /ICON_AWS_ACCOUNT_ID/);
  assert.throws(() => readConfig({ ICON_AWS_ACCOUNT_ID: "123" }), /12桁/);
  assert.throws(
    () => readConfig({ ...ACCOUNT, ICON_DOMAIN_NAME: "icons.example.com" }),
    /ICON_CERTIFICATE_ARN/,
  );
  assert.throws(() => readConfig({ ...ACCOUNT, ICON_REGISTER_CONCURRENCY: "0" }), /CONCURRENCY/);
});
