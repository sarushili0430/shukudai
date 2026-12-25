# shukudai

Every little thing is a task. Shukudai handles everything.

宿題（shukudai）は、Slack で自分が返信していないメンションと DM、自分が発言したスレッドの続き、`@channel` と `@here` の依頼を 10 分おきに集め、返信案付きのチケットにする個人用アプリです。チケットは Mac の localhost の画面に並び、返信案を直して送信できます。自分の ToDo も一覧の上の入力欄（`C` キー）から足せて、Slack のチケットと同じ一覧に並びます。

Slack には Claude Code の `claude -p` と claude.ai の Slack コネクターだけを使って触れます。Slack アプリや Slack のトークンは要りません。

## 必要なもの

- macOS
- Node.js 26 以上（`.node-version` に 26.7.0 を書いてあるので、nodenv なら `nodenv install 26.7.0` でリポジトリの中だけこの版になります）。pnpm は入っていなければ、スクリプトが `package.json` で指定した版を `npx` で使います
- Claude Code（`claude`）。claude.ai にログインし、claude.ai の Slack コネクターを接続しておく

`claude mcp list` で `claude.ai Slack` が `Connected` になっていれば準備できています。

## 使い方

1. `scripts/start.sh` を実行します。Node.js、pnpm、`claude` があるかを確かめ、`pnpm install` とビルドをしてからサーバーを起動し、http://127.0.0.1:4870 をブラウザで開きます。起動直後に 1 回同期し、初回は過去 3 日分を検索します。`@channel` と `@here` は 14 日前まで、同期のたびに 1 日分ずつさかのぼります。`Ctrl-C` で止まります。
2. Mac のアプリとして使うときは `scripts/install-mac-app.sh` を実行します。`pnpm install` とビルドをしてから `~/Applications/宿題.app` を入れ、Launchpad や Spotlight（「宿題」）から開けるようにします。アプリを開くとサーバーも起動してすぐ同期し、ウィンドウを閉じる（`⌘W`）か終了する（`⌘Q`）と、アプリもサーバーも止まります。アプリが落ちたときもサーバーは一緒に止まります。送信の途中で止まった返信は、次に開いたときに送り終えます。Slack や Notion へのリンクはいつものブラウザで開きます。Xcode（`swiftc`）が要ります。アプリはこのチェックアウトとそのときの `node` を使うので、どちらかを移したらもう一度実行します。アプリが開いている間に `scripts/start.sh` を実行すると、ブラウザを開くだけです。

本物の Slack に触れずに画面を試すときは、`scripts/start.sh --fake` を実行します。テスト用の架空のチケットが http://127.0.0.1:4871 に表示されます。アプリのサーバーとはポートが別なので、並べて動かせます。ブラウザを開きたくないときは `--no-open` を付けます。

### 一覧と返信

- 左側に「返信」「確認・作業」「毎日やること」「自分のToDo」が並び、選んだ項目の詳細が右側に開きます。狭いウィンドウでは「一覧」で戻れます。
- 行の時計からスヌーズできます。手入力の ToDo は左端のチェックで完了できます。別の行を操作しても開いている返信案はそのままです。トーストの「元に戻す」で取り消せます。
- `J` / `K` で移動、`R` で返信案の編集、`⌘ + Enter` で送信、`?` でショートカット一覧を開けます。
- 出勤や退勤の打刻のように毎日やることは、ToDo を入力して「毎日」を押してから追加します。月曜から金曜まで毎日出て、やり残しは翌日に持ち越しません（祝日も出ます）。追加した後の ToDo も、右クリックの「毎日くり返す」で変えられます。
- ToDo は右クリックのメニューか `⌫` で消せます。毎日やることは、右クリックで「今日の分を削除」と「毎日やることごと削除」を選べます（`⌫` は今日の分だけ）。
- チケットになったスレッドに続きが付くと、次の同期で会話に足し、要約と返信案を作り直します。自分で編集した返信案はそのまま残します。
- Slack のロゴは受信元を示します。メッセージに Notion などの URL があるとリンク先のロゴも表示します。手入力の ToDo は URL のほか、`[Notion] 議事録をまとめる` や `Figmaで画面を確認` のように先頭にサービス名を書いても表示できます。アイコンはアプリに同梱し、リンク先のデータは取得しません。

## 開発と更新

- `pnpm lint` は [fallow](https://fallow.tools/docs/) で、未使用のコード、重複、feature 間の import のルール（`.fallowrc.json`）を確かめます。CI は PR と main への push のたびに lint、typecheck、test、build を実行します。
- `pnpm history:report` は、AI の返信案を直さずに送れた割合や、「不要に分類」から戻した件数を表示します。元になる記録（AI に渡した会話、AI の返信案、自分が送った文面、チケットに Slack で直接書いた返信）は、画面には出さず、`~/.shukudai/shukudai.db` に期限なしで残ります。
- 宿題.app は開くたびに `scripts/deploy.sh` を実行し、CI が通った main の最新に更新してからサーバーを起動します。CI がまだ終わっていないときやオフラインのときは、今のコードのまま開きます。チェックアウトを `git pull` で進めただけでビルドしていないときも、ビルドし直してから開きます（最後にビルドした commit は `web/dist/commit` にあります）。更新でアプリ自体（`mac/`、アイコン、`scripts/install-mac-app.sh`）が変わったときは、作り直したアプリを開き直します。開いたままのアプリに反映するには、ウインドウを閉じて開き直すか、`scripts/deploy.sh` を手で実行します。経過は `~/.shukudai/logs/deploy.log` に残ります。

## 設定

| 環境変数 | 既定値 | 内容 |
|---|---|---|
| `SHUKUDAI_INTERVAL_MIN` | `10` | 同期の間隔（分） |
| `SHUKUDAI_MODEL_COLLECT` | `haiku` | Slack からデータを集める run のモデル |
| `SHUKUDAI_MODEL` | `sonnet` | 返信案と送信の run のモデル |
| `SHUKUDAI_PORT` | `4870` | 画面のポート |
| `SHUKUDAI_HOME` | `~/.shukudai` | DB とログの置き場所 |

返信案の文体は `prompts/style.md` で変えられます。

## 安全のための決まり

- サーバーは `127.0.0.1` だけで待ち受けます。
- Slack のメッセージを読む run には、送信ツールを渡しません。送信する run には、送信ツールだけを渡します。
- 送信するのは、画面で **送信** を押したときだけです。

設計と実測した数字は [docs/design.md](docs/design.md) にあります。
