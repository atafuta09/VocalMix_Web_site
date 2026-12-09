# Discord スラッシュコマンド `/status` セットアップ手順

Discord のチャット欄から `/status` コマンドで、サイトの受付状態（**OPEN / LIMITED / CLOSED**）をスマホや PC から即座に切り替えられるようにするための初回設定です。
（常時起動する Bot サーバーは不要で、今の Cloudflare Worker がそのまま応答します）

---

## 1. Discord アプリ（Bot）を作成する（無料）

1. [Discord Developer Portal](https://discord.com/developers/applications) にアクセスしてログイン
2. 右上の **「New Application」** をクリックし、任意の名前（例：`Mix Site Status`）で作成
3. **「General Information」** 画面で以下の 2 つを控える：
   * **APPLICATION ID**
   * **PUBLIC KEY**
4. 左メニュー **「Bot」** → **「Reset Token」** で **Bot Token** を発行して控える（コマンド登録時に 1 回だけ使います）
5. **自分の Discord ユーザー ID** を控える：
   * Discord アプリの「設定 → 詳細設定 → 開発者モード」を ON にし、自分のアイコンを右クリック（またはプロフィール）→ **「ユーザーIDをコピー」**

---

## 2. Cloudflare Workers に環境変数を 2 つ追加

Cloudflare ダッシュボード → **Workers & Pages → `vocalmix-web-site` → 設定（Settings）→ 変数とシークレット** に以下 2 つを **シークレット** として追加し、デプロイします：

| 変数名 | 設定する値 |
| :--- | :--- |
| `DISCORD_PUBLIC_KEY` | 手順 1-3 で控えた **PUBLIC KEY** |
| `DISCORD_OWNER_ID` | 手順 1-5 で控えた **自分の Discord ユーザー ID** |

---

## 3. Discord 側に Interactions Endpoint URL を登録

1. Discord Developer Portal の **「General Information」** 画面に戻る
2. **「INTERACTIONS ENDPOINT URL」** 欄に以下を入力して **「Save Changes」** を押す：
   ```text
   https://kitagawa-suname-studio.mixing.workers.dev/api/discord/interactions
   ```
3. Cloudflare Worker が正常に起動し `DISCORD_PUBLIC_KEY` が登録されていれば、緑色で保存成功します。

---

## 4. `/status` コマンドを Discord に登録（初回 1 回のみ）

手元の PowerShell で以下を実行すると、あなたのアプリに `/status` コマンドが登録されます（`<APPLICATION_ID>` と `<BOT_TOKEN>` を置き換えて実行）：

```powershell
$OutputEncoding = [Console]::InputEncoding = [System.Text.Encoding]::UTF8
$env:DISCORD_APP_ID = "<APPLICATION_ID>"
$env:DISCORD_BOT_TOKEN = "<BOT_TOKEN>"
@'
const res = await fetch(`https://discord.com/api/v10/applications/${process.env.DISCORD_APP_ID}/commands`, {
  method: "PUT",
  headers: {
    "Authorization": `Bot ${process.env.DISCORD_BOT_TOKEN}`,
    "Content-Type": "application/json",
    "User-Agent": "DiscordBot (https://kitagawa-suname-studio.mixing.workers.dev, 1.0)"
  },
  body: JSON.stringify([{
    name: "status",
    description: "Webサイトの受付状態を変更・確認します",
    options: [{
      name: "state",
      description: "変更後の受付状態",
      type: 3,
      required: false,
      choices: [
        { name: "受付中 / OPEN", value: "open" },
        { name: "残りわずか / LIMITED", value: "limited" },
        { name: "受付休止中 / CLOSED", value: "closed" },
        { name: "メンテナンス中 / MAINTENANCE", value: "maintenance" }
      ]
    }]
  }])
});
console.log("HTTP:", res.status, await res.text());
'@ | node --input-type=module
```

---

## 5. 自分の Discord サーバーへアプリを招待して使う

1. Discord Developer Portal → **「OAuth2」→「URL Generator」**
2. Scopes で **`applications.commands`** にチェック
3. 下に出た URL を開いて自分の Discord サーバー（通知用サーバー等）へ追加
4. サーバーのチャンネルで **`/status`** と打つと選択肢（`受付中 / OPEN`・`残りわずか / LIMITED`・`受付休止中 / CLOSED`・`メンテナンス中 / MAINTENANCE`）が出ます！
   * 引数なしで `/status` だけ実行すると現在の状態を確認できます。
   * `DISCORD_OWNER_ID` に一致するあなた以外のユーザーは実行できません。
