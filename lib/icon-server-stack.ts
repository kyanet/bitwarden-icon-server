import { join } from "node:path";

import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from "aws-cdk-lib";
import { HttpApi, HttpMethod } from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as acm from "aws-cdk-lib/aws-certificatemanager";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as logs from "aws-cdk-lib/aws-logs";
import * as route53 from "aws-cdk-lib/aws-route53";
import * as targets from "aws-cdk-lib/aws-route53-targets";
import * as s3 from "aws-cdk-lib/aws-s3";
import type { Construct } from "constructs";

const OFFICIAL_ICON_SERVER = "icons.bitwarden.net";
/** 登録用の鍵を置く SSM パラメータ。値はデプロイとは別に、手で登録する */
export const KEY_PARAMETER_NAME = "/bitwarden-icon-server/key";
/** パッチ版のアプリが、登録を受け付けるサーバーかどうかを見分けるための応答 */
export const DISCOVERY_PATH = "/.well-known/bitwarden-icon-server";
const DISCOVERY = { service: "kyanet/bitwarden-icon-server", version: 1 };

export interface IconServerStackProps extends StackProps {
  /** 独自ドメイン。省略すると CloudFront のドメインを使う */
  domain?: {
    name: string;
    /** us-east-1 の証明書 */
    certificateArn: string;
    /** 省略すると DNS レコードを作らない */
    hostedZone?: { hostedZoneId: string; zoneName: string };
  };
  /** 登録用 Lambda に予約する同時実行数。省略すると予約しない */
  registerConcurrency?: number;
}

/**
 * Bitwarden のアイコンサーバー。クライアントは `/<ホスト名>/icon.png` を取りに来る。
 * S3 に同じ名前の画像があればそれを返し、なければ公式のアイコンサーバーから返す。
 */
export class IconServerStack extends Stack {
  constructor(scope: Construct, id: string, props: IconServerStackProps = {}) {
    super(scope, id, props);
    const { domain } = props;

    const icons = new s3.Bucket(this, "Icons", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      comment: "Bitwarden icons: own images first, then the official server",
      domainNames: domain && [domain.name],
      certificate:
        domain && acm.Certificate.fromCertificateArn(this, "Certificate", domain.certificateArn),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // 日本の拠点を含む
      defaultBehavior: {
        origin: new origins.OriginGroup({
          primaryOrigin: origins.S3BucketOrigin.withOriginAccessControl(icons),
          fallbackOrigin: new origins.HttpOrigin(OFFICIAL_ICON_SERVER, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
          }),
          // 一覧の権限を与えていないので、S3 は画像がないとき 404 ではなく 403 を返す
          fallbackStatusCodes: [403, 404],
        }),
        allowedMethods: cloudfront.AllowedMethods.ALLOW_GET_HEAD,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
        // Cookie やクエリ文字列は、キャッシュにも公式サーバーにも渡さない
        cachePolicy: new cloudfront.CachePolicy(this, "CachePolicy", {
          minTtl: Duration.seconds(0),
          defaultTtl: Duration.minutes(5),
          // 公式は「アイコンなし」にも7日を指定する。登録した画像がすぐ出るよう、短く切り上げる。
          // 登録のたびに無効化する方式は、無効化が有料なので、鍵なしの登録を受け付ける以上は使わない
          maxTtl: Duration.minutes(5),
        }),
        // ブラウザにも7日残さないよう、公式の指定を上書きする
        responseHeadersPolicy: new cloudfront.ResponseHeadersPolicy(this, "ResponseHeaders", {
          customHeadersBehavior: {
            customHeaders: [
              { header: "Cache-Control", value: "public, max-age=300", override: true },
            ],
          },
        }),
      },
    });

    if (domain?.hostedZone != null) {
      const record = {
        zone: route53.HostedZone.fromHostedZoneAttributes(this, "Zone", domain.hostedZone),
        recordName: domain.name,
        target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(distribution)),
      };
      new route53.ARecord(this, "Ipv4", record);
      new route53.AaaaRecord(this, "Ipv6", record);
    }

    this.addDiscovery(distribution);
    this.addRegisterApi(icons, distribution, props.registerConcurrency);

    new CfnOutput(this, "IconsUrl", {
      value: `https://${domain?.name ?? distribution.distributionDomainName}`,
    });
    new CfnOutput(this, "BucketName", { value: icons.bucketName });
    new CfnOutput(this, "DistributionDomainName", { value: distribution.distributionDomainName });
  }

  /** CloudFront だけで固定の JSON を返す。オリジンには届かない */
  private addDiscovery(distribution: cloudfront.Distribution) {
    const discovery = new cloudfront.Function(this, "Discovery", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`function handler() {
  return {
    statusCode: 200,
    statusDescription: "OK",
    headers: {
      "content-type": { value: "application/json" },
      "cache-control": { value: "no-store" }
    },
    body: ${JSON.stringify(JSON.stringify(DISCOVERY))}
  };
}
`),
    });
    distribution.addBehavior(DISCOVERY_PATH, new origins.HttpOrigin(OFFICIAL_ICON_SERVER), {
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      functionAssociations: [
        { function: discovery, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST },
      ],
    });
  }

  /** パッチ版のデスクトップアプリから、公式にないアイコンを受け取る API */
  private addRegisterApi(
    icons: s3.Bucket,
    distribution: cloudfront.Distribution,
    concurrency?: number,
  ) {
    const logGroup = new logs.LogGroup(this, "RegisterLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const register = new NodejsFunction(this, "Register", {
      entry: join(__dirname, "../lambda/index.ts"),
      runtime: lambda.Runtime.NODEJS_24_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(29), // API Gateway の上限（30秒）より短くする
      // 鍵なしでも呼べるので、大量に呼ばれても費用が膨らまないように抑える
      reservedConcurrentExecutions: concurrency,
      environment: {
        BUCKET_NAME: icons.bucketName,
        KEY_PARAMETER_NAME,
        OFFICIAL_ICON_SERVER,
      },
      logGroup,
    });
    register.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:GetObject", "s3:PutObject"],
        resources: [icons.arnForObjects("*/icon.png")],
      }),
    );
    register.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter"],
        resources: [
          this.formatArn({ service: "ssm", resource: "parameter", resourceName: KEY_PARAMETER_NAME.slice(1) }),
        ],
      }),
    );

    new CfnOutput(this, "RegisterLogGroupName", { value: logGroup.logGroupName });

    const api = new HttpApi(this, "RegisterApi", {
      description: "Bitwarden icons: registration from the patched desktop app",
      createDefaultStage: false,
    });
    api.addRoutes({
      path: "/_register/{host}",
      methods: [HttpMethod.PUT],
      integration: new HttpLambdaIntegration("RegisterIntegration", register),
    });
    api.addStage("Stage", {
      stageName: "$default",
      autoDeploy: true,
      throttle: { rateLimit: 1, burstLimit: 10 },
    });

    // アイコンと同じドメインで受け付ける。アプリは、鍵をアイコンサーバー以外へ送らずに済む
    distribution.addBehavior(
      "/_register/*",
      new origins.HttpOrigin(`${api.apiId}.execute-api.${this.region}.${this.urlSuffix}`),
      {
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      },
    );
  }
}
