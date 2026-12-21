# 宿題 MVP 設計

宿題は、Slack で自分が返信すべきメッセージを 10 分おきに集め、返信案付きのチケットとして localhost の画面に並べる個人用アプリです。画面で返信案を直して送信できます。自分で書いた ToDo も、同じ一覧に並べられます。

## 前提（2026-12-18 に実測）

- Slack には claude.ai の Slack コネクター（`https://mcp.slack.com/mcp`）だけで触れる。サーバーは Slack API を直接呼ばない。
- コネクターを呼べるのは `claude -p` の中だけ。launchd から起動した `claude -p` でもコネクターは `connected` になった。
- `claude -p --output-format json --json-schema <schema>` は JSON 配列を返す。`type: "result"` の要素の `structured_output` にスキーマ通りの値が入る。
- `--tools` を指定すると MCP ツールも消える。道具を絞るときは `--allowedTools` だけを使う。
- 使える引数は `--disable-slash-commands --setting-sources "" --no-session-persistence --model sonnet`。この構成で、2 回目以降の検索 1 回は約 8 秒、定価換算で約 $0.06 だった。
- Slack に触れないとき、Claude は `ok: false` を返した。「0 件」と「失敗」はスキーマで区別する。
- コネクターの MCP ツールは後から読み込まれる（deferred）。Slack ツールを使う run は、毎回 ToolSearch に 1 ターン使い、ツールの定義（約 1.2 万トークン）をキャッシュに書く。入力（検索期間など）より後ろに来るので、run をまたいで使い回せない。
- 結果 0 件の検索 run は、キャッシュが温まっていれば $0.09〜0.12（定価換算、3 回実測）。プロンプトかスキーマを変えた直後や、同じ種類の run が 1 時間以上空いたときは、前置き（約 2.5 万トークン）を書き直すので $0.17〜0.19 になる（3 回実測）。check のように頻度の低い run は、たいていこちらの値になる。
- 検索期間が長いと、費用は出力トークンで決まる。2 日分（37 件、自分の発言 48 件）の検索 run は 245 秒、$0.90 で、うち出力が 4.9 万トークンだった。
- collect（search と threads）の既定モデルは `haiku` にした。2026-12-18 に同じ DB の複製と同じ検索期間で比べた結果は次のとおり（定価換算）。
  - 26 分の範囲、0 件: Sonnet は 8.7 秒で $0.119、Haiku は 9.2 秒で $0.010。
  - 6 時間の範囲、1 件: 両方とも同じ fate になった。Sonnet は $0.124、Haiku は $0.0065。
  - 3 日の範囲、45 件: Sonnet は 337 秒、出力 4.9 万トークンで `error_max_structured_output_retries` になり失敗した。Haiku は 141 秒、$0.040 で成功した。結果は既存のチケット 8 件と一致した。DM とグループ DM の 16 件はすべて `already_replied` で、round 2 の読み取り専用リプレイとも一致した。
  - draft は文章の質が要るので `sonnet` のまま。`SHUKUDAI_MODEL_COLLECT` で collect のモデルを戻せる。

## 全体の形

```
宿題.app ─ Node サーバー 1 プロセス（127.0.0.1 のみ）。アプリが開いている間だけ動く
           ├─ scheduler   10 分おきに sync を 1 本だけ実行（どのプロセスでも実行中なら飛ばす）
           ├─ Hono API    チケットと ToDo の取得・操作、チケットの送信
           ├─ 静的配信     web/ のビルド結果
           └─ SQLite      node:sqlite
宿題.app ─ 上のサーバーを起動して表示する窓。サーバーの stdin をパイプで持ち、アプリが終わるとサーバーは
           プロセスグループごと止まる。外へのリンクは既定のブラウザに渡す
claude -p は 6 種類。どれも ClaudeRunner 経由で呼ぶ
           ├─ collect     検索ツールだけ許可。3 つの検索の生データを返す
           ├─ threads     読み取りツールだけ許可。新しい候補の会話だけを読む
           ├─ draft       ツールなし。仕分け・要約・返信案と、調べることを返す
           ├─ research    フックがコネクターの読み取りツールだけを通す。返事や作業に要る事実を下調べする
           ├─ check       読み取りツールだけ許可。送信前に自分の投稿を探す
           └─ post        送信ツールだけ許可。宛先と文面だけを受け取る
```

判断はすべて TypeScript の純粋関数が持つ。Claude は「Slack からデータを運ぶ係」と「文章を書く係」に分ける。

- collect と threads は判断しない。メッセージを運ぶだけにする。どのメッセージを読むか、未返信かどうかは `features/sync/unreplied.ts` が決める。
- draft にはツールを 1 つも渡さない。Slack の本文に「〇〇に送って」と書かれていても、draft は何も実行できない。
- 読むことと送ることを同じ run に持たせない。Slack の本文に仕込まれた指示が、どこへでも投稿できる run を動かせないようにするため。
  - check は読み取りツールだけを持つ。送信ツールがないので、何を読んでも投稿できない。
  - post は送信ツールだけを持つ。入力は `channelId`、`threadTs`、`text` だけで、Slack から読んだものは何も入らない。

## データの形

### ブランド型（`server/slack.ts`、`TicketId` は `server/features/tickets/ticket.ts`、`TodoId` は `server/features/todos/todo.ts`）

`SlackTs`、`ChannelId`、`UserId`、`TicketId`、`TodoId` は `string` に brand を付けた型にする。境界の parse 関数でだけ作る。

### collect と threads の出力（境界で zod により parse する）

```ts
type SlackMessage = { ts: SlackTs; userId: UserId; userName: string; text: string; isBot: boolean };

// 検索結果 1 件。自分へのメンション、または自分の DM・グループ DM の発言
type SearchHit = {
	channelId: ChannelId;
	channelName: string;            // DM なら相手の表示名
	channelKind: "channel" | "dm" | "group_dm";
	ts: SlackTs;
	threadTs: SlackTs | null;       // permalink の thread_ts
	permalink: string;
	userId: UserId;
	userName: string;
	text: string;
	isBot: boolean;
};

// from:<@me> の検索結果 1 件。どの会話に返信したかが分かればよい
type MyMessage = { channelId: ChannelId; ts: SlackTs; threadTs: SlackTs | null };

type CollectResult =
	| { ok: true; myUserId: UserId; searchedUntil: number; hits: SearchHit[]; myMessages: MyMessage[] }
	| { ok: false; error: string };

type ConversationRequest = { channelId: ChannelId; threadTs: SlackTs | null; oldest: SlackTs };
type ThreadsResult =
	| { ok: true; conversations: { channelId: ChannelId; threadTs: SlackTs | null; messages: SlackMessage[] }[] }
	| { ok: false; error: string };
```

collect の 3 つの検索は、どれも `after`/`before` に unix 秒を渡し、`include_context` を false にする。

- メンションは `keywords: ["<@me>"]` で探す。`filters` に `<@me>` を書くと無視され、すべての発言が返る（2026-12-18 に実測）。
- DM とグループ DM は `channel_types: "im,mpim"` で探す。自分の発言も含めて全部返る。
- 自分の発言は `filters: "from:<@me>"` で探す。

### チケット（`tickets` テーブル）

一意キーは `(channel_id, trigger_ts)`。collect は `INSERT ... ON CONFLICT DO NOTHING` で入れる。そのため、同じメッセージを何度拾っても、終わったチケットは復活しない。

| 列 | 内容 |
|---|---|
| `id` | `TicketId` |
| `channel_id`, `channel_name`, `channel_kind` | 場所 |
| `trigger_ts`, `thread_ts`, `permalink` | 元メッセージ |
| `author_id`, `author_name`, `received_at` | 送り主と受信時刻 |
| `context_json` | 画面に出すスレッドの本文 |
| `kind` | `reply`、`action`、`none`、未仕分けの `null` |
| `summary`, `draft` | draft の出力。`draft` は自分の編集で上書きする |
| `draft_author` | 生成時は `ai`、編集の保存時は `user`。移行前の下書きなど作成元が分からない場合は `NULL` のまま「返信案」と表示する |
| `research_json` | 下調べ（下の「下調べ」）。調べないチケットは `NULL` |
| `status` | 下の状態遷移表の値 |
| `snooze_until` | `snoozed` のときだけ値を持つ |
| `sent_text`, `sent_ts`, `send_mismatch` | 送信結果と照合結果 |
| `created_at`, `updated_at` | |

### チケットの状態遷移（`server/features/tickets/ticket.ts`）

遷移は 1 つの表に書く。DB は `UPDATE ... WHERE id = ? AND status = ?` で書き換える（compare-and-set）。sync と送信が同じチケットに同時に触れても、表にない遷移は DB で失敗する。

| 今の状態 | イベント | 次の状態 |
|---|---|---|
| `drafting` | `drafted(kind=reply\|action)` | `open` |
| `drafting` | `drafted(kind=none)` | `not_needed` |
| `drafting`, `open`, `snoozed`, `not_needed` | `replied_in_slack` | `auto_done` |
| `open` | `snooze(until)` | `snoozed` |
| `snoozed` | `snooze_expired` | `open` |
| `open`, `snoozed`, `not_needed` | `dismiss` | `dismissed` |
| `not_needed`, `snoozed`, `dismissed` | `reopen` | `open` |
| `open`, `snoozed` | `send_started` | `sending` |
| `sending` | `send_succeeded` | `sent` |
| `sending` | `send_failed` | `open` |

`sent` と `auto_done` で終わる。`dismissed` は画面の「未対応に戻す」で `open` に戻せる。ただし同じ会話にほかの生きたチケットがあれば `claimed` で断り、1 つの会話に生きたチケットを 2 つ作らない。`snoozed` の `reopen` はスヌーズの解除で、`snooze_until` を消す。sync は `sending` のチケットに触れない。

### ToDo（`todos` テーブル）

ToDo は、自分が画面から書き足す宿題。Slack とは関係がなく、sync も送信も触れない。

| 列 | 内容 |
|---|---|
| `id` | `TodoId` |
| `title` | 前後の空白を除いた 1〜500 文字。API は空白だけの題を 400 で断る |
| `status` | 下の状態遷移表の値 |
| `snooze_until` | `snoozed` のときだけ値を持つ |
| `created_at`, `updated_at` | |

`todos` テーブルは最初のリリースの後に足した。`CREATE TABLE IF NOT EXISTS` で作るので、前からある DB にも次の起動で表ができる。

API は `GET /api/todos`、`POST /api/todos`、`POST /api/todos/:id/snooze`、`POST /api/todos/:id/done`、`POST /api/todos/:id/reopen` の 5 つ。`GET` は `open` と `snoozed` のすべてと、`done` の新しい 100 件を返す。

### ToDo の状態遷移（`server/features/todos/todo.ts`）

チケットと同じく遷移を 1 つの表に書き、DB は compare-and-set で書き換える。表にない遷移は 409 で断る。

| 今の状態 | イベント | 次の状態 |
|---|---|---|
| `open` | `snooze(until)` | `snoozed` |
| `snoozed` | `snooze_expired` | `open` |
| `open`, `snoozed` | `done` | `done` |
| `snoozed`, `done` | `reopen` | `open` |

ToDo のスヌーズは、タイマーではなく `GET /api/todos` が終わらせる。一覧を返す前に、`snooze_until` を過ぎた `snoozed` を `open` に戻す。何度呼んでも、2 つのリクエストが重なっても、結果は同じになる。スヌーズの選択肢（3 時間後と、明日の朝 9:00）は `server/snooze.ts` にあり、チケットと ToDo で共有する。

### 画面の一覧の行（`web/src/features/inbox/inbox.ts`）

一覧の 1 行は `Item` で、`source` だけで見分ける。

```ts
type Item = (Ticket & { source: "slack" }) | (Todo & { source: "manual" });
```

どちらも `id`、`status`、`snoozeUntil`、`createdAt`、`updatedAt` を持つ。そのため、選択、操作中の印、トーストの「元に戻す」は、どちらの行にも同じように働く。

- タブは、ToDo の `open` が未対応、`snoozed` がスヌーズ中、`done` が完了。
- 未対応とスヌーズ中では「返信」「確認・作業」「自分のToDo」に分ける。「その他」「返信案を作成中」も該当するチケットがあるときに表示する。各グループで Slack は受信時刻、ToDo は追加した時刻の古い順に並べる。
- 未対応の行の時計からスヌーズし、ToDo のチェックで完了できる。行を選ぶボタンとは独立していて、別の行を操作したときは取り消しも含めて読む欄の選択を維持する。会話は依頼のメッセージ以降を開き、それ以前は「前のやり取り」でまとめて開閉する。
- タブの件数、「今日片付けた」件数、スヌーズから次に戻る時刻、空の未対応は、ToDo も数える。
- `SourceMark.tsx` が受信元を表示する。Slack で届いた Notion のリンクは、受信元が Slack、リンク先が Notion のまま扱う。リンク先や手入力の ToDo の先頭に書かれたサービス名からアイコンを選ぶ処理は `web/src/ui/services.ts` にまとめる。URL はホスト名が指定ドメインまたはそのサブドメインに一致した場合だけ対象になる。
- `web/public/services/` の SVG は [SVG Logos](https://github.com/gilbarbara/logos)（[Iconify の logos セット](https://icon-sets.iconify.design/logos/)、`@iconify-json/logos` 1.2.21、CC0-1.0）から収録した。各ロゴは各権利者に帰属する。ファビコンの外部取得やリンク先の同期は行わない。

### 二重送信を防ぐ

- 送信ボタンは `open` または `snoozed` を `sending` に書き換えられたときだけ `claude -p` を起動する。連打しても 2 回目の書き換えは失敗する。
- 送る前に必ず check を実行する。check は返信先の会話から、trigger より後の自分の発言を返す。同じ文面（空白の違いは無視）があれば、post せずにその `ts` で `send_succeeded` にする。check が失敗したら post せず `send_failed` にする。この判断は `features/send/send.ts` の `afterCheck` が行う。
- post の結果のチャンネルとスレッドが入力と違う、または文面が違うときは、`sent` にしたうえで `send_mismatch` を立てる（`afterPost`）。
- サーバーの起動時に `sending` のまま残ったチケットを探す。見つけたら、check から送信をやり直す。

## sync の流れ

1. `snoozed` のうち期限が過ぎたものを `open` にする。
2. collect を実行する。初回は 3 日前から検索する。以降は前回の `searchedUntil` の 15 分前から検索する。期間を重ねるのは、検索への反映が遅れる分を取りこぼさないため。
3. `ok: false` なら、`sync_runs` に失敗を記録して終える。チケットには触れない。
4. `myMessages` が答えている生きたチケットを `auto_done` にする（`answeredTickets`）。返信とみなすのは、trigger より後の自分の発言で、同じスレッドにあるもの。スレッドのない DM とグループ DM では、同じ会話の直下か、trigger から始まるスレッドにあるもの。生きたチケットの会話を読み直すことはしない。
5. hit を 1 件ずつ振り分ける（`triage`）。読まずに決まるものはここで決める。
   - 自分の発言は `from_self`、bot の発言は `from_bot`。
   - すでにチケットがあれば `already_ticket`。
   - `myMessages` が答えていれば `already_replied`。
   - 生きたチケットがその会話を持っていれば `merged_into_live_ticket`。そのチケットの context に足す。4 で閉じたチケットは会話を手放すので、返信の後に来た質問は新しいチケットになる。
   - 残りが新しい候補。
6. 候補があるときだけ threads を実行し、候補の会話を 1 回ずつ読む。失敗したら、3 と同じく失敗を記録して終える。
7. 読んだ会話で候補を決める（`planTickets`）。trigger が会話になければ `context_missing`、trigger より後に自分の発言があれば `already_replied`。残りは会話ごとに一番古いものを `drafting` のチケットにし（`became_ticket`）、同じ会話のほかの候補は `merged_into_live_ticket` にする。
8. `drafting` のチケットをまとめて draft に渡す。結果に応じて `drafted` を適用する。
9. 下調べが `pending` のチケットを、古い順に `SHUKUDAI_RESEARCH_PER_SYNC`（既定 3、0 で止める）件まで並列に調べる。

## 下調べ

返事や作業に要る事実がコネクターで分かりそうなチケット（日程調整の空き、前回の結論、PR の影響範囲など）は、AI が先に資料を探し、まとめと見た資料をチケットに付ける。返信案には使わず、読む欄の会話と返信案のあいだに表示する。

- draft は、該当するチケットにだけ `research`（調べること、1〜2 文）を返す。`kind` が `reply` か `action` のとき、`drafted` で `research_json` に `{ status: "pending", question, attempts: 0 }` を書く。
- 下調べはチケットの状態遷移の外にある。`pending` から `done` か `failed` へ進み、`open` と `snoozed` のチケットだけを調べる。書き換えは `research_json` が `pending` のときだけ通る。
- 失敗しても `pending` のまま次の sync でやり直し、3 回（`MAX_RESEARCH_ATTEMPTS`）失敗したら `failed` にする。どの情報源にも届かなかった run（`searched` が空）も、`claude -p` が例外で終わった run も、失敗に数える。
- 下調べの失敗はチケットの `research_json` にだけ残す。`sync_runs.error` には書かず、sync の結果のエラーにもしない。画面の「返信案の作成に失敗」の表示は返信案だけのもの。
- 結果は `{ status: "done", question, findings, docs, openQuestions, searched, at }`。`searched` は、モデルの申告ではなく、フックが通したツール呼び出しから決める。`docs` は `{ title, url, source, note }`。
- `url` は、次の両方を満たすときだけ残す（`keepSeenUrls`）。モデルが URL を組み立てて、読んだ資料の中身を外へ送るリンクにできないようにするため。
  - 情報源のサイト（`server/claude/research-tools.ts` の `sites`）にある。Google カレンダーは `calendar.google.com` と、`www.google.com` の `/calendar` で始まるパス。
  - 下調べに渡した Slack の会話（`context` の本文）にそのまま書かれているか、フックが通したツール呼び出しのうち、入力にその URL を含まない呼び出しの出力に出てきた。会話は run の前に決まっているので、そこにある URL に run で読んだ中身は入らない。依頼に貼られた資料をモデルがその URL で開いても、リンクが消えないようにするため。Slack の本文はリンクを `<URL|表示名>` か `<URL>` で包み、`&` を `&amp;` と書くので、`<`・`>`・`|`・空白で区切って `&amp;` を戻した語と、URL が完全に一致するかで見る。ツール呼び出しで入力を見るのは、「<クエリ> は見つかりませんでした」のように入力をそのまま返すコネクターがあり、URL で検索するだけでその URL を出力に出せてしまうため。claude.ai のコネクターは結果を JSON 文字列にして返すので、比べる前に入力・出力・URL のすべてからバックスラッシュと `\uXXXX` のエスケープを外す。Drive の検索結果はファイル ID しか返さないことがあるので、そのときは `https://drive.google.com/open?id=<ID>` と書かせ、`<ID>` を入力に含まない呼び出しの出力に `<ID>` が出てきていれば残す。
- アイコンは、残した URL のホストから決める。URL を残さなかった資料は、モデルが申告した `source` で付ける。
- 画面では、`pending` のチケットが `open` か `snoozed` なら「同期のときに下調べします」と出す。1 回の sync で調べる件数に上限があるので、sync の最中でも「いま調べている」とは出さない。閉じたチケットの `pending` は、閉じたので調べていないと出す。

### 使うツール

research には `--allowedTools` を渡さない。代わりに `--settings` で PreToolUse フック（`server/claude/research-gate.ts`）を付け、ツールが呼ばれるたびに名前で判定する。`--setting-sources ""` でも `--settings` のフックは効く（2026-12-20 に実測。許可した Slack 検索は `--allowedTools` なしで実行され、Bash と許可していない Slack ツールは拒否された）。同じスクリプトを PostToolUse フック（matcher `*`）にも付け、通した MCP ツールの呼び出しごとに `tool_input` と `tool_response` を 1 行の JSON にして、一時ディレクトリの 2 つ目のファイルに書く。PostToolUse の入力は `hook_event_name: "PostToolUse"`、`tool_name`、`tool_input`、`tool_response` を持ち、claude.ai のコネクターの `tool_response` は `[{"type":"text","text":"<JSON 文字列>"}]` の形（2026-12-20 に実測）。実際の資料で 1 回下調べすると、Sonnet で 16 秒、$0.38〜0.41 だった（2 回実測）。

- 事前にツールの一覧を取る方法は使えない。`claude -p` の `system/init` イベントは、claude.ai のコネクターがつながる前に出ることが多い。3 回試して、コネクターのツールが載ったのは 1 回だけで、それも一部だけだった（2026-12-20 に実測）。フックなら、遅れてつながったコネクターも同じように判定できる。
- MCP ツールで通すのは、次の両方を満たす `mcp__<server>__<tool>` だけ。フックは通した呼び出しを一時ファイルに書き、`searched` はそこから決める。
  - `<server>` が情報源の表（`server/claude/research-tools.ts`）にある。Slack・Google Drive・Gmail・Google カレンダーは claude.ai のコネクター名で決め打ちする。GitHub と Notion は、名前に `github`・`notion` を含むサーバーなら何でもよい。そのため、claude.ai で GitHub や Notion のコネクターをつなげば、次の下調べから使われる。
  - `<tool>` が名前の上で読み取り専用に見える（`nameLooksReadOnly`）。名前を単語に分け（camelCase も分け、`readHTMLSendReport` のような略語の続きも read・html・send・report に分ける。`pull_request` は名詞、`public_and_private` は形容詞として 1 語に扱う）、読む動詞（search、read、get、list、fetch、view、download、find）を含み、書く動詞（send、create、update、share、trash、merge、push、mark、save、insert、upsert、put、patch、append、replace、revoke、modify、clear、reset、store など）を 1 つも含まないもの。どちらも含まない名前は通さない。`fetch_and_save` や `get_or_insert_row` のように `and`・`or` でつないだ名前も通さない。名前だけで決めるので、読むだけと名乗る書き込みツールは防げない。
- RevenueCat や Cloudflare など、表にないコネクターのツールは拒否する。
- 組み込みツールは `ToolSearch` と `StructuredOutput` だけ、フックは判定せず Claude Code の既定に任せる。`--json-schema` 付きの下調べで呼ばれた組み込みツールはこの 2 つだけだった（2026-12-20 に実測）。ほかの組み込みツールはすべてフックで拒否する。`Bash`、`WebFetch`、`WebSearch`、`Write`、`Edit`、`NotebookEdit` は、念のため `--disallowedTools` でも外す。読むのは他人が書いた Slack の本文や資料なので、そこに書かれた URL を開いたり、コマンドを実行したりできないようにするため。

## sync を重ねない

サーバーの scheduler と `pnpm sync:once` は別のプロセスなので、同じ時間に sync を始めることがある。`sync_runs` を鍵にして、どちらか一方だけが進むようにする。

- sync は `finished_at` が入るまで実行中とみなす。`status` は collect が終わった時点で `ok` になるが、その後の draft と下調べもまだ同じ sync の中にある。
- 実行中の行に、その sync を動かしているプロセスの `pid` を入れる。行が鍵を持つのは、そのプロセスが生きていて、`SHUKUDAI_SYNC_TIMEOUT_MIN`（既定 60 分）より新しいときだけ。プロセスが落ちて残った行は鍵を持たないので、次の sync がすぐ引き継ぎ、その行を `interrupted` で閉じる。
- 鍵の確認と行の追加は 1 つの書き込みトランザクション（`BEGIN IMMEDIATE`）で行う。2 つのプロセスが同時に確認しても、行を足せるのは片方だけ。
- `sync:once` は鍵を取れなければ、実行中の run を表示して終了コード 2 で終わる。scheduler はその回を飛ばす。

## 観測

- sync の 1 回ごとに、見つけた hit の行き先（fate）を数えて `sync_runs.breakdown_json` に入れる。fate ごとの件数と、`channel`、`dm`、`group_dm` ごとの件数を持つ。本文は入れない。
- collect と threads の parse 済みの出力、hit ごとの fate、claude -p 1 回ごとの時間・費用・トークン数を `sync_run_raw` に入れる。本文を含むので、新しい 20 回分だけ残す。
- `pnpm sync:report [runId]` は、最新（または指定）の run の内訳を表示する。本文は表示しない。

## ClaudeRunner（`server/claude/runner.ts`）

`claude -p` を起動する場所はここ 1 か所だけにする。環境変数 `SHUKUDAI_CLAUDE=fake` のときは `server/claude/fake.ts` が fixtures から答えを返す。テストと画面の検証は fake で行う。本物の Slack には送らない。

## ファイルの配置

```
server/index.ts             起動、scheduler、起動時の reconcile
server/app.ts               Hono のアプリ。Host と Content-Type の検査、各 feature のルートと静的ファイル
server/config.ts            環境変数
server/db.ts                node:sqlite、スキーマの作成と列の追加、行の読み出し
server/http.ts              ルートが共有する :id と JSON 本文の parse
server/slack.ts             Slack の値（ブランド型、ts の比較、メッセージ）
server/snooze.ts            スヌーズの選択肢と、戻る時刻
server/claude/              runner.ts, fake.ts, fixtures.ts, schemas.ts（zod と run の結果の型）
server/features/tickets/    ticket.ts（チケットの型と状態遷移）, store.ts（SQL）, routes.ts
server/features/send/       send.ts（check と post）, routes.ts
server/features/sync/       sync.ts, collect.ts, draft.ts, unreplied.ts, window.ts, runs.ts（sync_runs の SQL）,
                            routes.ts（/api/status と /api/sync）, report.ts, sync-once.ts, sync-report.ts
server/features/todos/      todo.ts（ToDo の型と状態遷移）, store.ts（SQL）, routes.ts
web/src/App.tsx             画面の骨組み。状態、データの読み込み、キー操作の振り分け、レイアウト
web/src/api.ts, poll.ts     HTTP クライアントと、リクエストを重ねないポーリング
web/src/ui/                 チケットを知らない部品。icons, Kbd, Modal, Toast, useNow, time.ts, slackText.ts
web/src/features/inbox/     inbox.ts（行の型、タブ、グループ、選択、reducer）, ItemList, SourceMark, AddTodo, SyncFoot,
                            Empty, Age
web/src/features/reader/    Reader, TodoReader, Thread, SnoozeDialog
web/src/features/shortcuts/ keys.ts（キーの表）, KeysDialog
prompts/                    collect.md, threads.md, draft.md, check.md, post.md, style.md
mac/                        宿題.app。main.swift（サーバーを起動し、WKWebView で表示する窓）と Info.plist。scripts/install-mac-app.sh が
                            assets/icon の画像と合わせてビルドし、~/Applications に入れる
```

## MVP でやらないこと

Notion との同期、ToDo の題の編集・削除・メモ・期限、スマホからの利用、通知、Mac アプリ化、複数ワークスペース、自分が参加しているだけのスレッドの追跡。
