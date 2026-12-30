# bitwarden-icon-server

Bitwarden の「アイコンのサーバー URL」に指定する、自分専用のアイコンサーバーです。AWS（CloudFront、S3、Lambda）で動きます。

- 自分で登録した画像を優先し、なければ公式の `icons.bitwarden.net` から返します。
- 拡張機能、スマホ、デスクトップなど、アイコンのサーバー URL を設定できる Bitwarden ならどれでも使えます。
- [パッチ版のデスクトップアプリ](https://github.com/kyanet/bitwarden-clients)と組み合わせると、公式にないアイコンが自動で登録されます。

非公式のもので、Bitwarden, Inc. とは関係ありません。

## 仕組み

| パス | 内容 |
|---|---|
| `GET /<ホスト名>/icon.png` | アイコン。S3 になければ公式から返す |
| `GET /.well-known/bitwarden-icon-server` | 登録に対応したサーバーだと見分けるための応答 |
| `PUT /_register/<ホスト名>` | アイコンの登録 |

## 設置

AWS アカウント、Node.js 24、AWS CLI が必要です。

```sh
git clone https://github.com/kyanet/bitwarden-icon-server.git
cd bitwarden-icon-server
npm ci
cp .env.example .env    # AWS アカウント ID などを書く
npx cdk bootstrap aws://<アカウント ID>/ap-northeast-1    # CDK を初めて使う場合だけ
npm run deploy
```

最後に表示される `IconsUrl` を、Bitwarden の「アイコンのサーバー URL」に入れます。ログイン画面でサーバーに「セルフホスト」を選ぶと出てくる欄です。公式の bitwarden.com を使っている場合、ほかの欄は空のままで構いません。

- 独自ドメインは任意です。使う場合は、`us-east-1` に ACM の証明書を用意して `.env` に書きます。
- 新しい AWS アカウントでは、Lambda の同時実行数の上限が小さく、デプロイが `ReservedConcurrentExecutions` のエラーで失敗することがあります。`.env` に `ICON_REGISTER_CONCURRENCY=none` を書くと通ります。

## アイコンの自動登録

パッチ版のデスクトップアプリは、アイコンのサーバー URL がこのサーバーだと確認できたときだけ、公式にないアイコンを登録します。アプリ側の設定は要りません。

| | 鍵なし（初期状態） | 鍵あり |
|---|---|---|
| アプリが自動で見つけた favicon | 登録する | 登録する |
| `icon` フィールドで指定した画像 | 登録しない | 登録する |
| 送られるもの | ホスト名と favicon の URL | ホスト名と画像 |
| 画像の取得元 | このサーバーが、同じドメインの中から取得 | アプリが送信 |

鍵なしの登録は誰でも呼べます。ただし画像そのものは受け取らず、ホスト名と同じドメインにある `favicon.ico` だけを取りに行くので、無関係な画像を登録されることはありません。

### 鍵の登録

鍵は、サーバー側では SSM パラメータストアに、アプリ側では Bitwarden の保管庫に置きます。

1. Bitwarden で、新しいログインのアイテムを作ります。
   - ウェブサイトの URI: アイコンのサーバー URL（例: `https://icons.example.com`）
   - パスワード: 生成機能で作った、記号を含まない32文字以上の値
2. そのパスワードをコピーし、SSM に登録します。貼り付けた内容は画面にも履歴にも残りません。

   ```sh
   read -rs KEY    # 貼り付けて Enter
   aws ssm put-parameter --region ap-northeast-1 --name /bitwarden-icon-server/key \
     --type SecureString --overwrite --value "$KEY"
   unset KEY
   ```

3. 1分ほど待ってから、アプリでアイテムの一覧を表示します。

鍵を変えるときは、両方を同じ値に更新します。やめるときは、アイテムを消し、`aws ssm delete-parameter --name /bitwarden-icon-server/key` を実行します。

次のアイテムは鍵として使われません。

- 20文字未満のもの、または空白や日本語を含むもの
- ゴミ箱やアーカイブにあるもの
- マスターパスワードの再入力を求めるもの、パスワードを表示する権限がないもの

### 登録の決まり

- 公式にアイコンがあるホストは登録しません。公式がエラーを返して確認できないときは、`icon` フィールドの画像だけを登録します。
- `icon` フィールドの画像は、自動で見つけた画像や手動で登録した画像を置き換えます。
- 自動で見つけた画像は、登録済みの画像を置き換えません。
- IP アドレス（IPv4）や `.local` など、LAN の中だけのホストは、鍵がある場合の `icon` フィールドの画像だけを受け付けます。
- PNG、ICO、JPEG、GIF、WebP、BMP を受け付けます。上限は、鍵なしが 128 KB、鍵ありが 512 KB です。SVG は受け付けません。
- 登録が表示に反映されるまで、最長10分ほどかかります。

## 手動での登録と削除

ホスト名は、アイテムの URI と完全に同じにします（`www.` の有無も区別します）。

```sh
aws s3 cp favicon.ico "s3://<BucketName>/login.example.com/icon.png" --content-type image/x-icon
aws s3 rm "s3://<BucketName>/login.example.com/icon.png"
```

ファイル名は常に `icon.png` ですが、中身は ico でも構いません。`--content-type` は実際の形式に合わせます。

## 公開範囲と費用

- 登録したアイコンは、ホスト名を知っていれば誰でも見られます。一覧は取得できませんが、存在を知られたくないサイトは登録しないでください。`icon` フィールドで LAN の中の機器に画像を付けた場合も、`10.0.0.1` のようなアドレスを直接指定すれば、画像の有無が分かります。
- Lambda のログにホスト名は残りません。CloudFront と S3 のアクセスログは無効です。
- 個人の利用なら、費用はほとんどかかりません。鍵なしの登録を大量に呼ばれた場合に備え、回数（毎秒1回）、同時実行数（2）、画像の大きさに上限を付けています。それでも心配な場合は、AWS Budgets で通知を設定してください。

## GitHub Actions でのデプロイ

フォークしたリポジトリでは、`main` への push で自動デプロイできます。PR ではビルド、テスト、`cdk diff` だけを行います。

1. AWS アカウントに GitHub の OIDC プロバイダーがなければ作ります。

   ```sh
   aws iam create-open-id-connect-provider \
     --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com
   ```

2. Actions が使うロールを、手元から作ります。リポジトリを作り直したときも、同じコマンドで更新します。

   ```sh
   npx cdk deploy BitwardenIconServerGithubRoles \
     -c githubSubject="$(gh api repos/<所有者>/<リポジトリ>/actions/oidc/customization/sub --jq .sub_claim_prefix)"
   ```

3. `.env` の値を、リポジトリの Secrets に登録します。公開リポジトリでは Actions のログも公開されますが、Secrets の値は伏せ字になります。

   ```sh
   gh secret set -f .env
   ```

   `ICON_AWS_REGION` と `ICON_REGISTER_CONCURRENCY` を変える場合だけは、Secrets ではなく Variables に登録します。

## スタックの削除

`npx cdk destroy BitwardenIconServer` で削除できます。登録した画像を失わないよう、S3 バケットは残ります。
