import { createHash, timingSafeEqual } from "node:crypto";

import {
  detectImageType,
  isHostname,
  isPublicHostname,
  isSameSiteUrl,
  MAX_ICON_BYTES,
} from "./validate";

/** API Gateway（HTTP API、ペイロード 2.0）のイベントのうち、使うものだけ */
export interface RegisterEvent {
  headers: Record<string, string | undefined>;
  pathParameters?: Record<string, string | undefined>;
  queryStringParameters?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
}

/** auto: アプリやこのサーバーが見つけた画像、custom: 利用者が `icon` フィールドで指定した画像 */
export type IconSource = "auto" | "custom";

export interface Dependencies {
  /** SSM に登録された鍵。未登録なら null */
  getKey(): Promise<string | null>;
  /** 公式のアイコンサーバーにこのホストのアイコンがあるか */
  officialHasIcon(host: string): Promise<boolean>;
  /** 同じ登録ドメインの中から画像を取得する。取得できなければ null */
  fetchIcon(host: string, url: URL, maxBytes: number): Promise<Uint8Array | null>;
  /** 保存する。auto は登録済みなら何もしない。custom は auto と、内容の違う custom を置き換える */
  save(
    host: string,
    body: Uint8Array,
    contentType: string,
    source: IconSource,
  ): Promise<"registered" | "updated" | "exists">;
  /** 登録の結果を残す。鍵と URL は渡さない */
  log(entry: LogEntry): void;
}

export interface LogEntry {
  /** ホスト名として正しくなければ null */
  host: string | null;
  kind: string;
  withKey: boolean;
  result: string;
}

/** 短い鍵は総当たりで破られうるので、登録されていても使わない */
export const MIN_KEY_LENGTH = 20;
/** 鍵なしで登録できる大きさ。誰でも登録できるので、S3 を埋められても費用が膨らまないよう小さくする */
export const MAX_ANONYMOUS_ICON_BYTES = 128 * 1024;

const respond = (statusCode: number, result: string) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ result }),
});

function isAuthorized(header: string, key: string | null): boolean {
  const given = /^Bearer (\S+)$/.exec(header)?.[1];
  if (given == null || key == null || key.length < MIN_KEY_LENGTH) {
    return false;
  }
  const hash = (text: string) => createHash("sha256").update(text).digest();
  return timingSafeEqual(hash(given), hash(key));
}

/** 本文 `{"icon": "https://.../favicon.ico"}` の URL。条件に合わなければ null */
function parseIconUrl(body: Buffer, host: string): URL | null {
  try {
    const url = new URL(JSON.parse(body.toString("utf8")).icon);
    const isFavicon = url.pathname.endsWith("/favicon.ico") && url.search === "";
    return isFavicon && isSameSiteUrl(url, host) ? url : null;
  } catch {
    return null;
  }
}

/**
 * PUT /_register/{host}: ホストのアイコンを登録する。公式にあるホストは登録しない。
 *
 * - 鍵なし: 本文は favicon の URL。画像はこのサーバーが同じ登録ドメインの中から取得する。
 *   画像そのものは受け取らないので、誰が呼んでも、そのサイト自身の画像しか登録されない。
 * - 鍵あり: 本文は画像そのもの。`?kind=custom` なら `icon` フィールドの画像として優先する。
 *
 * LAN の中だけのホストは、鍵ありの `kind=custom` に限って受け付ける。
 */
export function createHandler(deps: Dependencies) {
  return async (event: RegisterEvent) => {
    const host = event.pathParameters?.host ?? "";
    const entry = {
      host: isHostname(host) ? host : null,
      kind: event.queryStringParameters?.kind === "custom" ? "custom" : "auto",
      withKey: event.headers.authorization != null,
    };
    try {
      const response = await handle(event);
      deps.log({ ...entry, ...JSON.parse(response.body) });
      return response;
    } catch (error) {
      deps.log({ ...entry, result: "error" });
      throw error;
    }
  };

  async function handle(event: RegisterEvent) {
    const { authorization } = event.headers;
    if (authorization != null && !isAuthorized(authorization, await deps.getKey())) {
      return respond(401, "unauthorized");
    }
    const host = event.pathParameters?.host ?? "";
    const kind = event.queryStringParameters?.kind ?? "auto";
    const isPublic = isPublicHostname(host);
    const isChosenByOwner = authorization != null && kind === "custom";
    if (!isPublic && !(isChosenByOwner && isHostname(host))) {
      return respond(400, "invalid-host");
    }
    const body = Buffer.from(event.body ?? "", event.isBase64Encoded ? "base64" : "utf8");

    if (authorization != null) {
      if (kind !== "auto" && kind !== "custom") {
        return respond(400, "invalid-kind");
      }
      if (body.length > MAX_ICON_BYTES) {
        return respond(413, "too-large");
      }
      // 公式は、反応しないサイトにはいつまでも 503 や時間切れを返す。利用者が選んだ画像なら、
      // 公式が答えられないときは登録する。自動で見つけた画像では、公式が全体に不調のときに
      // 公式にあるものまで登録しないよう、エラーのまま返して後で送り直させる
      return register(host, body, kind, async () => {
        if (!isPublic) {
          return false; // 公式にあるはずがないので、LAN の中の名前を公式に伝えない
        }
        const official = deps.officialHasIcon(host);
        return kind === "custom" ? official.catch(() => false) : official;
      });
    }

    if (kind !== "auto") {
      return respond(401, "unauthorized");
    }
    const url = parseIconUrl(body, host);
    if (url == null) {
      return respond(400, "invalid-icon-url");
    }
    const [icon, official] = await Promise.all([
      deps.fetchIcon(host, url, MAX_ANONYMOUS_ICON_BYTES),
      deps.officialHasIcon(host),
    ]);
    return icon == null
      ? respond(422, "icon-not-found")
      : register(host, icon, "auto", async () => official);
  }

  async function register(
    host: string,
    icon: Uint8Array,
    source: IconSource,
    isOfficial: () => Promise<boolean>,
  ) {
    const contentType = detectImageType(icon);
    if (contentType == null) {
      return respond(415, "not-an-image");
    }
    if (await isOfficial()) {
      return respond(200, "official");
    }
    const result = await deps.save(host, icon, contentType, source);
    return respond(result === "registered" ? 201 : 200, result);
  }
}
