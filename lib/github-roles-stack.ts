import { CfnOutput, Duration, Stack, type StackProps } from "aws-cdk-lib";
import * as iam from "aws-cdk-lib/aws-iam";
import type { Construct } from "constructs";

const ISSUER = "token.actions.githubusercontent.com";
const ROLE_PREFIX = "bitwarden-icon-server";

interface GithubRolesStackProps extends StackProps {
  /** GitHub のトークンの `sub` のうち、リポジトリを表す前半。`repo:所有者/名前` の形 */
  subject: string;
  /** `cdk diff` に読ませるスタック */
  targetStackName: string;
}

/**
 * GitHub Actions が引き受けるロール。OIDC プロバイダーはアカウントに1つしか作れないので、既存のものを使う。
 *
 * 2026-07-15 より後に作ったリポジトリでは、`sub` に所有者とリポジトリの数値 ID が入る
 * （`repo:所有者@ID/名前@ID`）。それ以前のものは名前だけなので、GitHub に問い合わせた値を受け取る。
 */
export class GithubRolesStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubRolesStackProps) {
    super(scope, id, props);

    // `*` などが混ざると、他人のリポジトリからも使えるロールになりかねない
    if (!/^repo:[\w.-]+(@\d+)?\/[\w.-]+(@\d+)?$/.test(props.subject)) {
      throw new Error("githubSubject には repo:所有者/名前 の形の値を指定してください");
    }
    const provider = iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(
      this,
      "Github",
      `arn:aws:iam::${this.account}:oidc-provider/${ISSUER}`,
    );
    const trust = (ref: string) =>
      new iam.OpenIdConnectPrincipal(provider, {
        StringEquals: {
          [`${ISSUER}:aud`]: "sts.amazonaws.com",
          [`${ISSUER}:sub`]: `${props.subject}:${ref}`,
        },
      });

    const deploy = new iam.Role(this, "Deploy", {
      roleName: `${ROLE_PREFIX}-deploy`,
      description: "GitHub Actions (main): cdk deploy",
      assumedBy: trust("ref:refs/heads/main"),
      maxSessionDuration: Duration.hours(1),
    });
    deploy.addToPolicy(
      new iam.PolicyStatement({
        actions: ["sts:AssumeRole"],
        resources: ["deploy", "file-publishing", "lookup"].map(
          (kind) =>
            `arn:aws:iam::${this.account}:role/cdk-hnb659fds-${kind}-role-${this.account}-${this.region}`,
        ),
      }),
    );

    // CDK の lookup ロールはアカウント全体を読めるので、PR には使わせず、このスタックだけを読ませる
    const diff = new iam.Role(this, "Diff", {
      roleName: `${ROLE_PREFIX}-diff`,
      description: "GitHub Actions (pull requests): cdk diff",
      assumedBy: trust("pull_request"),
      maxSessionDuration: Duration.hours(1),
    });
    diff.addToPolicy(
      new iam.PolicyStatement({
        actions: ["cloudformation:DescribeStacks", "cloudformation:GetTemplate"],
        resources: [
          `arn:aws:cloudformation:${this.region}:${this.account}:stack/${props.targetStackName}/*`,
        ],
      }),
    );

    new CfnOutput(this, "DeployRoleArn", { value: deploy.roleArn });
    new CfnOutput(this, "DiffRoleArn", { value: diff.roleArn });
  }
}
