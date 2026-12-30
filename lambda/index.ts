import { createHash } from "node:crypto";

import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { GetParameterCommand, ParameterNotFound, SSMClient } from "@aws-sdk/client-ssm";

import { fetchSiteIcon } from "./fetch-icon";
import { createHandler, type IconSource } from "./handler";

const { BUCKET_NAME, KEY_PARAMETER_NAME, OFFICIAL_ICON_SERVER } = process.env;
/** 鍵を変えてから有効になるまでの時間 */
const KEY_CACHE_MS = 60_000;

const s3 = new S3Client({});
const ssm = new SSMClient({});
let cachedKey: { value: string | null; expires: number } | undefined;

export const handler = createHandler({
  async getKey() {
    if (cachedKey == null || cachedKey.expires < Date.now()) {
      cachedKey = { value: await readKey(), expires: Date.now() + KEY_CACHE_MS };
    }
    return cachedKey.value;
  },

  async officialHasIcon(host) {
    const response = await fetch(`https://${OFFICIAL_ICON_SERVER}/${host}/icon.png`, {
      method: "HEAD",
      // 相手サイトの反応が遅いと、公式が「なし」と答えるまで8秒以上かかる
      signal: AbortSignal.timeout(24_000),
    });
    if (response.ok) {
      return true;
    }
    if (response.status === 404) {
      return false;
    }
    // 公式の一時的な不調を「アイコンなし」と取り違えない
    throw new Error(`Official icon server returned ${response.status}`);
  },

  // console.log は時刻などを前に付けるので、JSON として検索できるようそのまま書き出す
  log: (entry) => void process.stdout.write(`${JSON.stringify(entry)}\n`),

  fetchIcon: (host, url, maxBytes) => fetchSiteIcon(host, url, maxBytes),

  async save(host, body, contentType, source) {
    const object = {
      Bucket: BUCKET_NAME,
      Key: `${host}/icon.png`,
      Body: body,
      ContentType: contentType,
      Metadata: { source },
    };
    if (await putIf({ ...object, IfNoneMatch: "*" })) {
      return "registered";
    }
    if (source === "auto") {
      return "exists";
    }
    const current = await s3.send(new HeadObjectCommand({ Bucket: BUCKET_NAME, Key: object.Key }));
    // S3 の暗号化（SSE-S3）で1回で保存した画像の ETag は、内容の MD5 になる
    const etag = `"${createHash("md5").update(body).digest("hex")}"`;
    if (current.ETag === etag && (current.Metadata?.source as IconSource) === "custom") {
      return "exists";
    }
    return (await putIf({ ...object, IfMatch: current.ETag })) ? "updated" : "exists";
  },
});

async function readKey(): Promise<string | null> {
  try {
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name: KEY_PARAMETER_NAME, WithDecryption: true }),
    );
    return Parameter?.Value?.trim() ?? null;
  } catch (error) {
    if (error instanceof ParameterNotFound) {
      return null;
    }
    throw error;
  }
}

/** 条件付きで保存する。条件に合わなければ何もせず false */
async function putIf(input: ConstructorParameters<typeof PutObjectCommand>[0]): Promise<boolean> {
  try {
    await s3.send(new PutObjectCommand(input));
    return true;
  } catch (error) {
    // 412: 条件に合わない、409: 同時に別の登録が進行中
    const status = error instanceof S3ServiceException ? error.$metadata.httpStatusCode : null;
    if (status === 412 || status === 409) {
      return false;
    }
    throw error;
  }
}
