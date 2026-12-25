import type { IconServerStackProps } from "./icon-server-stack";

type Env = Record<string, string | undefined>;

/**
 * 環境ごとの値。リポジトリには書かず、環境変数（手元では `.env`、GitHub Actions では Secrets）から読む。
 * 一覧と意味は `.env.example` を参照。
 */
export function readConfig(env: Env): IconServerStackProps & { env: { account: string; region: string } } {
  // GitHub Actions では、未設定の Secrets は空文字になる
  const read = (name: string) => env[name]?.trim() || undefined;
  const need = (name: string, reason: string) => {
    const value = read(name);
    if (value == null) {
      throw new Error(`環境変数 ${name} を設定してください（${reason}）`);
    }
    return value;
  };

  // 別のアカウントへ誤って入れないよう、手元の認証情報から推測せず、必ず指定させる
  const account = need("ICON_AWS_ACCOUNT_ID", "デプロイ先の AWS アカウント");
  if (!/^\d{12}$/.test(account)) {
    throw new Error("ICON_AWS_ACCOUNT_ID には12桁のアカウント ID を指定してください");
  }

  const concurrency = read("ICON_REGISTER_CONCURRENCY") ?? "2";
  if (concurrency !== "none" && !/^[1-9]\d*$/.test(concurrency)) {
    throw new Error("ICON_REGISTER_CONCURRENCY には1以上の整数か none を指定してください");
  }

  const domainName = read("ICON_DOMAIN_NAME");
  const zoneId = read("ICON_HOSTED_ZONE_ID");
  return {
    env: { account, region: read("ICON_AWS_REGION") ?? "ap-northeast-1" },
    registerConcurrency: concurrency === "none" ? undefined : Number(concurrency),
    domain:
      domainName == null
        ? undefined
        : {
            name: domainName,
            certificateArn: need("ICON_CERTIFICATE_ARN", "独自ドメインの証明書"),
            hostedZone:
              zoneId == null
                ? undefined
                : {
                    hostedZoneId: zoneId,
                    zoneName: need("ICON_HOSTED_ZONE_NAME", "Route 53 のゾーン名"),
                  },
          },
  };
}
