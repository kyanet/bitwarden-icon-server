import assert from "node:assert/strict";
import { test } from "node:test";

import { App } from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";

import { GithubRolesStack } from "../lib/github-roles-stack";

const props = {
  env: { account: "111111111111", region: "ap-northeast-1" },
  subject: "repo:someone@1/icons@123",
  targetStackName: "Target",
};
const template = Template.fromStack(new GithubRolesStack(new App(), "Test", props));

function role(name: string) {
  const [entry] = Object.entries(
    template.findResources("AWS::IAM::Role", { Properties: { RoleName: name } }),
  );
  const [id, resource] = entry;
  const policies = Object.values(template.findResources("AWS::IAM::Policy")).filter((p) =>
    p.Properties.Roles.some((r: { Ref: string }) => r.Ref === id),
  );
  return {
    trust: resource.Properties.AssumeRolePolicyDocument.Statement,
    managed: resource.Properties.ManagedPolicyArns,
    statements: policies.flatMap((p) => p.Properties.PolicyDocument.Statement),
  };
}

function assertTrust(trust: any[], ref: string) {
  assert.equal(trust.length, 1);
  assert.deepEqual(trust[0].Condition, {
    StringEquals: {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": `repo:someone@1/icons@123:${ref}`,
    },
  });
}

test("デプロイ用ロールは main だけが使え、CDK のロールを引き受けることしかできない", () => {
  const { trust, managed, statements } = role("bitwarden-icon-server-deploy");
  assertTrust(trust, "ref:refs/heads/main");
  assert.equal(managed, undefined);
  assert.equal(statements.length, 1);
  assert.equal(statements[0].Action, "sts:AssumeRole");
  for (const arn of statements[0].Resource) {
    assert.match(arn, /^arn:aws:iam::111111111111:role\/cdk-hnb659fds-/);
  }
});

test("PR 用ロールは、対象のスタックを読むことしかできない", () => {
  const { trust, managed, statements } = role("bitwarden-icon-server-diff");
  assertTrust(trust, "pull_request");
  assert.equal(managed, undefined);
  assert.equal(statements.length, 1);
  assert.deepEqual(statements[0].Action, [
    "cloudformation:DescribeStacks",
    "cloudformation:GetTemplate",
  ]);
  assert.match(JSON.stringify(statements[0].Resource), /stack\/Target\/\*/);
});

test("リポジトリを特定できない値なら止める", () => {
  new GithubRolesStack(new App(), "Old", { ...props, subject: "repo:someone/icons" });
  for (const subject of ["*", "repo:someone/*", "repo:someone@1", "repo:someone/icons:ref"]) {
    assert.throws(() => new GithubRolesStack(new App(), "Bad", { ...props, subject }), subject);
  }
});
