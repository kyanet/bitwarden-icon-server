import assert from "node:assert/strict";
import { test } from "node:test";

import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";

import { IconServerStack } from "../lib/icon-server-stack";

const props = {
  env: { account: "111111111111", region: "ap-northeast-1" },
  registerConcurrency: 2,
  domain: {
    name: "icons.example.com",
    certificateArn: "arn:aws:acm:us-east-1:111111111111:certificate/test",
    hostedZone: { hostedZoneId: "ZTEST", zoneName: "example.com" },
  },
};
const template = Template.fromStack(new IconServerStack(new App(), "Test", props));
const [distribution] = Object.values(template.findResources("AWS::CloudFront::Distribution"));
const behavior = (path: string) =>
  distribution.Properties.DistributionConfig.CacheBehaviors.find(
    (b: { PathPattern: string }) => b.PathPattern === path,
  );

test("S3 を先に見て、なければ公式サーバーへ回す", () => {
  const [dist] = Object.values(template.findResources("AWS::CloudFront::Distribution"));
  const config = dist.Properties.DistributionConfig;
  const [group] = config.OriginGroups.Items;
  const [first, second] = group.Members.Items.map((m: { OriginId: string }) =>
    config.Origins.find((o: { Id: string }) => o.Id === m.OriginId),
  );
  assert.ok(first.S3OriginConfig);
  assert.ok(first.OriginAccessControlId);
  assert.equal(second.DomainName, "icons.bitwarden.net");
  assert.deepEqual(group.FailoverCriteria.StatusCodes.Items, [403, 404]);
  assert.equal(config.DefaultCacheBehavior.TargetOriginId, group.Id);
});

test("バケットは公開せず、CloudFront に読み取りだけを許可する", () => {
  template.hasResourceProperties("AWS::S3::Bucket", {
    PublicAccessBlockConfiguration: { BlockPublicPolicy: true, RestrictPublicBuckets: true },
  });
  template.hasResourceProperties("AWS::S3::BucketPolicy", {
    PolicyDocument: {
      Statement: Match.arrayWith([
        Match.objectLike({
          Action: "s3:GetObject",
          Effect: "Allow",
          Principal: { Service: "cloudfront.amazonaws.com" },
        }),
      ]),
    },
  });
});

test("ブラウザでのキャッシュは、公式の指定にかかわらず5分にする", () => {
  template.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
    ResponseHeadersPolicyConfig: {
      CustomHeadersConfig: {
        Items: [{ Header: "Cache-Control", Value: "public, max-age=300", Override: true }],
      },
    },
  });
  const [dist] = Object.values(template.findResources("AWS::CloudFront::Distribution"));
  assert.ok(dist.Properties.DistributionConfig.DefaultCacheBehavior.ResponseHeadersPolicyId);
});

test("独自ドメインを、IPv4 と IPv6 の両方で CloudFront に向ける", () => {
  template.hasResourceProperties("AWS::CloudFront::Distribution", {
    DistributionConfig: { Aliases: ["icons.example.com"] },
  });
  for (const Type of ["A", "AAAA"]) {
    template.hasResourceProperties("AWS::Route53::RecordSet", {
      Name: "icons.example.com.",
      Type,
      AliasTarget: Match.anyValue(),
    });
  }
});

test("独自ドメインを指定しなければ、DNS も証明書も使わない", () => {
  const plain = Template.fromStack(new IconServerStack(new App(), "Plain"));
  plain.resourceCountIs("AWS::Route53::RecordSet", 0);
  const [dist] = Object.values(plain.findResources("AWS::CloudFront::Distribution"));
  assert.equal(dist.Properties.DistributionConfig.Aliases, undefined);
});

test("CloudFront に残る「アイコンなし」は5分まで", () => {
  template.hasResourceProperties("AWS::CloudFront::CachePolicy", {
    CachePolicyConfig: { MaxTTL: 300 },
  });
});

test("このサーバーだと見分けられる応答を、CloudFront だけで返す", () => {
  const [fn] = Object.values(template.findResources("AWS::CloudFront::Function"));
  const response = new Function(`${fn.Properties.FunctionCode}; return handler();`)();
  assert.equal(response.statusCode, 200);
  assert.deepEqual(JSON.parse(response.body), {
    service: "kyanet/bitwarden-icon-server",
    version: 1,
  });
  const { FunctionAssociations } = behavior("/.well-known/bitwarden-icon-server");
  assert.equal(FunctionAssociations[0].EventType, "viewer-request");
});

test("登録はアイコンと同じドメインで受け、キャッシュせず API へ渡す", () => {
  const { AllowedMethods, TargetOriginId, ViewerProtocolPolicy, CachePolicyId } =
    behavior("/_register/*");
  assert.ok(AllowedMethods.includes("PUT"));
  assert.equal(ViewerProtocolPolicy, "https-only");
  assert.equal(CachePolicyId, "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"); // CachingDisabled
  const origin = distribution.Properties.DistributionConfig.Origins.find(
    (o: { Id: string }) => o.Id === TargetOriginId,
  );
  assert.match(JSON.stringify(origin.DomainName), /execute-api/);
  template.hasResourceProperties("AWS::ApiGatewayV2::Route", {
    RouteKey: "PUT /_register/{host}",
  });
});

test("登録用の Lambda は、アイコンの読み書きと鍵の読み取りしかできない", () => {
  const statements = Object.values(template.findResources("AWS::IAM::Policy")).flatMap(
    (p) => p.Properties.PolicyDocument.Statement,
  );
  assert.deepEqual(
    statements.map((s) => s.Action),
    [["s3:GetObject", "s3:PutObject"], "ssm:GetParameter"],
  );
  assert.match(JSON.stringify(statements[0].Resource), /icon\.png/);
  assert.match(JSON.stringify(statements[1].Resource), /:parameter\/bitwarden-icon-server\/key"/);
});

test("登録の回数と同時実行数に上限がある", () => {
  template.hasResourceProperties("AWS::ApiGatewayV2::Stage", {
    DefaultRouteSettings: { ThrottlingRateLimit: 1, ThrottlingBurstLimit: 10 },
  });
  template.hasResourceProperties("AWS::Lambda::Function", { ReservedConcurrentExecutions: 2 });
});
