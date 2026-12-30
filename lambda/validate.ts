import { getDomain } from "tldts";

/** パッチ版（kyanet/bitwarden-clients）の上限と同じ */
export const MAX_ICON_BYTES = 512 * 1024;

/** 外から見えないホスト。社内や家の構成が漏れるので、利用者が画像を指定したものだけを受け付ける */
const PRIVATE_SUFFIXES = new Set([
  "local",
  "localhost",
  "localdomain",
  "internal",
  "intranet",
  "private",
  "corp",
  "home",
  "lan",
  "arpa",
  "test",
  "invalid",
  "onion",
  "i2p",
]);

/**
 * `.` を含むホスト名か、IPv4 アドレスか。ポート付き、大文字、日本語のままのドメインは断る。
 * `.` のない名前は、公式のクライアントがアイコンを取りに来ないので受け付けない。
 */
export function isHostname(host: string): boolean {
  const labels = host.split(".");
  return (
    host.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) => /^[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label))
  );
}

/** 公開のホスト名か。IP アドレスや、LAN の中だけの名前は断る */
export function isPublicHostname(host: string): boolean {
  const tld = host.slice(host.lastIndexOf(".") + 1);
  return isHostname(host) && /^[a-z]/.test(tld) && !PRIVATE_SUFFIXES.has(tld);
}

/**
 * 画像の形式を中身から判定する。送られてきた Content-Type は信用しない。
 * SVG はスクリプトを含められるので受け付けない。
 */
export function detectImageType(body: Uint8Array): string | null {
  const at = (offset: number, bytes: number[]) => bytes.every((b, i) => body[offset + i] === b);
  if (at(0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (at(0, [0x00, 0x00, 0x01, 0x00])) return "image/x-icon";
  if (at(0, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (at(0, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (at(0, [0x52, 0x49, 0x46, 0x46]) && at(8, [0x57, 0x45, 0x42, 0x50])) return "image/webp";
  // favicon.ico の中身が BMP のサイトもある。目印が2バイトしかないので、ファイルサイズの欄も確かめる
  if (at(0, [0x42, 0x4d]) && body.length >= 26 && Buffer.from(body).readUInt32LE(2) === body.length) {
    return "image/bmp";
  }
  return null;
}

/**
 * サーバーが自分で取りに行ってよいアイコンの URL か。鍵なしの登録で、他人が好きな画像を
 * 登録したり、このサーバーに無関係な場所へアクセスさせたりできないよう、
 * アイコンを付けるホストと同じ登録ドメインの、標準のポートだけを許す。
 */
export function isSameSiteUrl(url: URL, host: string): boolean {
  const domain = registrableDomain(host);
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    isPublicHostname(url.hostname) &&
    domain != null &&
    registrableDomain(url.hostname) === domain
  );
}

/** `github.io` のような共用のドメインは、利用者ごとに別のドメインとして扱う */
const registrableDomain = (host: string) => getDomain(host, { allowPrivateDomains: true });
