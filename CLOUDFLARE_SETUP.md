# Cloudflare Pages + R2 + Discord 連携セットアップ手順

このサイトは **Cloudflare Pages** にホストすることで、GitHub リポジトリ（`atafuta09/VocalMix_Web_site`）と連動した自動デプロイに加え、`functions/api/upload/*` による **大容量WAVのR2直接アップロード** と **Discord Webhook 通知** が動作します。

> [!IMPORTANT]
> Discord Webhook URL や R2 の API キーは、絶対に `index.html` や `wrangler.toml` へ直書きして Git にコミットしないでください。必ず Cloudflare の環境変数（Secret）へ登録してください。

---

## 1. Cloudflare R2 バケットの作成と設定

1. Cloudflare ダッシュボード → **R2 Object Storage** → **Create bucket**
   * バケット名例：`atafuta09-vocal-uploads`
2. **CORS ポリシー設定**（ブラウザから R2 へ直接 PUT アップロードするために必須）
   * 作成したバケットの **Settings** → **CORS Policy** に以下を設定：
   ```json
   [
     {
       "AllowedOrigins": [
         "https://*.workers.dev",
         "https://*.pages.dev",
         "https://atafuta09.github.io"
       ],
       "AllowedMethods": ["PUT", "GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```
   （※独自ドメインを使う場合は `AllowedOrigins` に追加してください）
3. **30日自動削除（ライフサイクルルール）**
   * バケットの **Settings** → **Object lifecycle rules** → **Add rule**
   * Prefix：`orders/`
   * Action：**Delete uploaded objects after 30 days**
4. **R2 API トークンの発行**
   * R2 トップ画面右側の **Manage R2 API Tokens** → **Create API token**
   * Permissions：**Object Read & Write**（対象バケット：`atafuta09-vocal-uploads`）
   * 表示された **Access Key ID**、**Secret Access Key**、および R2 ダッシュボード記載の **Account ID** を控える

---

## 2. Cloudflare Pages への接続とデプロイ

1. Cloudflare ダッシュボード → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**
2. GitHub リポジトリ `atafuta09/VocalMix_Web_site` を選択
3. ビルド設定：
   * Production branch：`main`
   * Build command：（空欄）
   * Build output directory：`/`（ルート）
4. **Save and Deploy** を実行

---

## 3. 環境変数（シークレット）の登録

デプロイ後、Cloudflare Pages プロジェクトの **Settings** → **Environment variables**（Production）に以下の 5 つを登録（暗号化／Secret 推奨）し、再デプロイ（**Retry deployment**）します。

| 変数名 | 設定する値 |
| :--- | :--- |
| `DISCORD_WEBHOOK_URL` | Discord チャンネルで発行した Webhook URL |
| `R2_ACCOUNT_ID` | Cloudflare の Account ID |
| `R2_BUCKET_NAME` | 作成した R2 バケット名（例：`atafuta09-vocal-uploads`） |
| `R2_ACCESS_KEY_ID` | 発行した R2 API トークンの Access Key ID |
| `R2_SECRET_ACCESS_KEY` | 発行した R2 API トークンの Secret Access Key |

---

## 4. 動作の流れ

1. クライアントがサイトで音源を選択して送信
2. `/api/upload/init` が拡張子・合計容量（最大 1 GB）を検証し、ファイルごとの R2 署名付き PUT URL（15分有効）を発行
3. ブラウザが R2 へ直接 PUT 送信（進捗バーがリアルタイム更新）
4. `/api/upload/complete` が R2 の 7日間有効なダウンロード URL を生成し、Discord チャンネルへ受付番号・見積もり・DL リンクを自動通知
