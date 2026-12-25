import { isSameSiteUrl } from "./validate";

const TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 5;

/**
 * ホストのアイコンを、同じ登録ドメインの中から取得する。取得できなければ null。
 * 転送先も1段ずつ同じ条件で確かめる。URL は保管庫の内容なので、エラーにもログにも出さない。
 */
export async function fetchSiteIcon(
  host: string,
  iconUrl: URL,
  maxBytes: number,
  fetcher: typeof fetch = fetch,
): Promise<Uint8Array | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = iconUrl;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isSameSiteUrl(url, host)) {
        return null;
      }
      const response = await fetcher(url, {
        redirect: "manual",
        signal,
        headers: {
          accept: "image/*,*/*;q=0.8",
          "user-agent": "Mozilla/5.0 (compatible; bitwarden-icon-server)",
        },
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location != null) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      return await readAtMost(response, maxBytes);
    }
  } catch {
    // 名前解決の失敗や時間切れ。例外の文面にはホスト名が入るので、捨てる
  }
  return null;
}

/** Content-Length は信用せず、上限を超えた時点で読むのをやめる */
async function readAtMost(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > maxBytes) {
      return null; // for await を抜けると、残りの受信も打ち切られる
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
