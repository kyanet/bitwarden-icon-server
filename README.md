# bitwarden-icon-server

Bitwarden の「アイコンのサーバー URL」に指定する自分専用のアイコンサーバーです。AWS（CloudFront、S3、Lambda）で動きます。

- 自分で登録した画像を優先し、なければ公式の `icons.bitwarden.net` から返します。
- ブラウザー拡張機能、スマホ、デスクトップなど、アイコンのサーバー URL を設定できる Bitwarden ならどれでも使えます。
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

最後に表示される `IconsUrl` がアイコンサーバーの URL です。

- 独自ドメインは任意です。使う場合は `us-east-1` に ACM の証明書を用意して `.env` に書きます。
- 新しい AWS アカウントは Lambda の同時実行数の上限が小さいため、デプロイが `ReservedConcurrentExecutions` のエラーで失敗することがあります。`.env` に `ICON_REGISTER_CONCURRENCY=none` を書くと通ります。

## Bitwarden 側の設定

アイコンサーバーの URL はログイン画面で設定します。ブラウザー拡張機能、Android アプリ、デスクトップアプリのそれぞれで必要です。

1. ログイン済みならログアウトします。Android アプリでは、アカウントの一覧で自分のアカウントを長押しするとログアウトできます。
2. ログイン画面にあるサーバーの選択欄（「アクセス中」または「ログイン先」）を開き、「自己ホスト型」を選びます。
3. 「カスタム環境」の「アイコンのサーバー URL」に `IconsUrl` の値を入れて保存します。デスクトップアプリでは「アイコンサーバー URL」と表示されます。
4. いつもどおりログインします。

公式の bitwarden.com を使っている場合、ほかの欄は空のままで構いません。空の欄には bitwarden.com のサーバーが使われるので、保管庫は今までと同じものです。bitwarden.eu や自分で立てたサーバーを使っている場合は、そのサーバーの URL も入力してください。

## アイコンの自動登録

パッチ版のデスクトップアプリは設定された URL がこのサーバーだと確認できたときだけ、公式にないアイコンを登録します。何もしなくても動きますが、鍵を登録すると登録できるアイコンが増えます。

| | 鍵なし（初期状態） | 鍵あり |
|---|---|---|
| アプリが自動で見つけたアイコン | 登録する | 登録する |
| `icon` フィールドで指定した画像 | 登録しない | 登録する |
| アプリが送るもの | ホスト名と `favicon.ico` の URL | ホスト名と画像そのもの |
| 画像を取りに行くもの | このサーバー | アプリ |

### 鍵の役割

登録の受け口はインターネットに公開されていて、URL を知っていれば誰でも呼べます。そのため、相手が誰か分からない登録では画像を受け取りません。サーバーがそのサイト自身の `favicon.ico` を取りに行き、それを登録します。他人が呼んでも、そのサイト本来のアイコンしか登録できません。

鍵は「この登録は持ち主のアプリからのもの」という証明です。鍵が合えばアプリが送った画像をそのまま信用できるので、サーバーが自分では確かめられない次の画像も登録できます。

- `icon` フィールドで指定した画像（別のサイトの画像や自作の画像でもよい）
- サーバーからのアクセスを拒否するサイトのアイコン
- ルーターや NAS など、サーバーからは見えない LAN の中の機器に `icon` フィールドで付けた画像

### 鍵の登録

同じ値を、アプリが読む Bitwarden の保管庫とサーバーが読む SSM パラメータストアの両方に置きます。

1. Bitwarden で新しいログインのアイテムを作ります。
   - ウェブサイトの URI: アイコンサーバーの URL（例: `https://icons.example.com`）
   - パスワード: **20文字以上のランダムな値**。生成機能で作ります。記号も使えます。
2. そのパスワードをコピーして SSM に登録します。貼り付けた内容は画面にも履歴にも残りません。

   ```sh
   read -rs KEY    # 貼り付けて Enter
   aws ssm put-parameter --region ap-northeast-1 --name /bitwarden-icon-server/key \
     --type SecureString --overwrite --value="$KEY"
   unset KEY
   ```

3. 5分ほど待ってからアプリでアイテムの一覧を表示します。SSM に登録する前にアプリが鍵を送って断られると、その鍵を5分間使わないためです。

鍵を変えるときは両方を同じ値に更新します。やめるときはアイテムを消し、`aws ssm delete-parameter --region ap-northeast-1 --name /bitwarden-icon-server/key` を実行します。

次のアイテムは鍵として使われません。

- パスワードが20文字未満のもの、空白や日本語（全角文字）を含むもの
- ごみ箱やアーカイブにあるもの
- マスターパスワードの再入力を求めるもの、パスワードを表示する権限がないもの

### 登録の決まり

- 公式にアイコンがあるホストは登録しません。公式がエラーを返して確認できないときは `icon` フィールドの画像だけを登録します。
- `icon` フィールドの画像は自動で見つけた画像や手動で登録した画像を置き換えます。
- 自動で見つけた画像は登録済みの画像を置き換えません。
- IP アドレス（IPv4）や `.local` など LAN の中だけのホストに登録できるのは、鍵がある場合の `icon` フィールドの画像だけです。
- 登録できる形式は PNG、ICO、JPEG、GIF、WebP、BMP です。SVG は受け付けません。
- 画像の大きさの上限は鍵なしで 128 KB、鍵ありで 512 KB です。
- 登録が表示に反映されるまで最長10分ほどかかります。

### `icon.png` という名前と画像の形式

URL とファイル名は中身の形式にかかわらず `icon.png` です。Bitwarden のアプリが必ず `/<ホスト名>/icon.png` を取りに来るためで、変換はしていません。画像は元の形式のまま保存し、実際の形式を `Content-Type` で伝えます。ブラウザーやアプリは名前ではなく中身と `Content-Type` で判断するので、ICO や JPEG でも表示されます。

## 手動での登録と削除

ホスト名はアイテムの1つ目の URI と完全に同じにします（`www.` の有無も区別します）。`--content-type` には画像の実際の形式を指定します。

```sh
aws s3 cp favicon.ico "s3://<BucketName>/login.example.com/icon.png" --content-type image/x-icon
aws s3 rm "s3://<BucketName>/login.example.com/icon.png"
```

## 登録したアイコンの公開範囲

登録したアイコンはホスト名を知っていれば誰でも見られます。登録の一覧は取得できませんが、存在を知られたくないサイトは登録しないでください。LAN の中の機器に付けた画像も、`10.0.0.1` のようなアドレスを直接指定されると有無が分かります。

## 利用状況の確認

登録の要求は断ったものも含めて CloudWatch Logs に1件ずつ残ります。保存期間は1か月です。`<RegisterLogGroupName>` はデプロイの最後に表示されます。

```sh
aws logs tail "<RegisterLogGroupName>" --region ap-northeast-1 --since 1d --format short --filter-pattern '{ $.result = "*" }'
```

```json
{"host":"login.example.com","kind":"custom","withKey":true,"result":"registered"}
```

| `result` | 意味 |
|---|---|
| `registered` / `updated` | 登録した / 置き換えた |
| `exists` / `official` | 登録済み / 公式にあるので登録しなかった |
| `unauthorized` | 鍵が違う |
| `error` | 公式の応答が遅いなどの理由で失敗した |
| その他 | ホスト名や画像が条件に合わず断った |

アイコンが表示された回数と通信量は CloudFront のコンソールのグラフで確認できます。「誰がいつどのサイトのアイコンを見たか」の記録（アクセスログ）は取っていません。Bitwarden を開くたびに保管庫にあるサイトの一覧がログに残ってしまうためです。

## 費用

個人の利用なら費用はほとんどかかりません。鍵なしの登録を他人に大量に呼ばれた場合に備えて、回数（毎秒1回）、同時実行数（2）、画像の大きさに上限を付けています。料金の急な増加に気付けるようにするには AWS Budgets で通知を設定してください。

## GitHub Actions でのデプロイ

このリポジトリを自分の GitHub アカウントにフォークすると、`main` への push で自動デプロイできます。PR ではビルド、テスト、`cdk diff` だけを行います。

1. 自分のリポジトリ名を変数に入れます。以降のコマンドで使います。

   ```sh
   REPO=octocat/bitwarden-icon-server    # github.com/ に続く「ユーザー名/リポジトリ名」に書き換える
   ```

2. AWS アカウントに GitHub の OIDC プロバイダーがなければ作ります。

   ```sh
   aws iam create-open-id-connect-provider \
     --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com
   ```

3. Actions が使うロールを手元から作ります。リポジトリを作り直したときも同じコマンドで更新します。`gh api` の行ではそのリポジトリの Actions が名乗る識別子を GitHub に問い合わせています（`repos/` は GitHub API のパスで、手元のフォルダとは関係ありません）。

   ```sh
   SUBJECT=$(gh api "repos/$REPO/actions/oidc/customization/sub" --jq .sub_claim_prefix)
   npx cdk deploy BitwardenIconServerGithubRoles -c githubSubject="$SUBJECT"
   ```

4. `.env` の値をリポジトリの Secrets に登録します。公開リポジトリでは Actions のログも公開されますが、Secrets の値は伏せ字になります。

   ```sh
   gh secret set -f .env -R "$REPO"
   ```

   `ICON_AWS_REGION` と `ICON_REGISTER_CONCURRENCY` を変える場合だけは Secrets ではなく Variables に登録します。

## スタックの削除

`npx cdk destroy BitwardenIconServer` で削除できます。登録した画像を失わないよう S3 バケットは残ります。
