# 宿題 MVP 設計

宿題は、Slack で自分が返信すべきメッセージを 10 分おきに集め、返信案付きのチケットとして localhost の画面に並べる個人用アプリです。画面で返信案を直して送信できます。

## 前提（2026-12-18 に実測）

- Slack には claude.ai の Slack コネクター（`https://mcp.slack.com/mcp`）だけで触れる。サーバーは Slack API を直接呼ばない。
- コネクターを呼べるのは `claude -p` の中だけ。launchd から起動した `claude -p` でもコネクターは `connected` になった。
- `claude -p --output-format json --json-schema <schema>` は JSON 配列を返す。`type: "result"` の要素の `structured_output` にスキーマ通りの値が入る。
- `--tools` を指定すると MCP ツールも消える。道具を絞るときは `--allowedTools` だけを使う。
- 使える引数は `--disable-slash-commands --setting-sources "" --no-session-persistence --model sonnet`。この構成で、2 回目以降の検索 1 回は約 8 秒、定価換算で約 $0.06 だった。
- Slack に触れないとき、Claude は `ok: false` を返した。「0 件」と「失敗」はスキーマで区別する。

## 全体の形

```
launchd ─ Node サーバー 1 プロセス（127.0.0.1 のみ）
           ├─ scheduler   10 分おきに sync を 1 本だけ実行（実行中なら飛ばす）
           ├─ Hono API    チケットの取得・操作・送信
           ├─ 静的配信     web/ のビルド結果
           └─ SQLite      node:sqlite
claude -p は 4 種類。どれも ClaudeRunner 経由で呼ぶ
           ├─ collect     Slack 読み取りツールだけ許可。生データを返す
           ├─ draft       ツールなし。仕分け・要約・返信案を返す
           ├─ check       読み取りツールだけ許可。送信前に自分の投稿を探す
           └─ post        送信ツールだけ許可。宛先と文面だけを受け取る
```

判断はすべて TypeScript の純粋関数が持つ。Claude は「Slack からデータを運ぶ係」と「文章を書く係」に分ける。

- collect は判断しない。メッセージを運ぶだけにする。未返信かどうかは `domain/unreplied.ts` が決める。
- draft にはツールを 1 つも渡さない。Slack の本文に「〇〇に送って」と書かれていても、draft は何も実行できない。
- 読むことと送ることを同じ run に持たせない。Slack の本文に仕込まれた指示が、どこへでも投稿できる run を動かせないようにするため。
  - check は読み取りツールだけを持つ。送信ツールがないので、何を読んでも投稿できない。
  - post は送信ツールだけを持つ。入力は `channelId`、`threadTs`、`text` だけで、Slack から読んだものは何も入らない。

## データの形

### ブランド型（`server/domain/types.ts`）

`SlackTs`、`ChannelId`、`UserId`、`TicketId` は `string` に brand を付けた型にする。境界の parse 関数でだけ作る。

### collect の出力（境界で zod により parse する）

```ts
type SlackMessage = { ts: SlackTs; userId: UserId; text: string; isBot: boolean };

type CollectedItem = {
	channelId: ChannelId;
	channelName: string;            // DM なら相手の表示名
	channelKind: "channel" | "dm" | "group_dm";
	triggerTs: SlackTs;             // メンションまたは DM のメッセージ
	threadTs: SlackTs | null;       // スレッド内なら親の ts
	permalink: string;
	authorName: string;
	context: SlackMessage[];        // スレッド（DM なら会話）の発言。trigger とその後の発言を必ず含む
};

type CollectResult =
	| { ok: true; myUserId: UserId; searchedUntil: number; items: CollectedItem[]; rechecks: Recheck[] }
	| { ok: false; error: string };

type Recheck = { ticketId: TicketId; messagesAfterTrigger: SlackMessage[] };
```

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
| `status` | 下の状態遷移表の値 |
| `snooze_until` | `snoozed` のときだけ値を持つ |
| `sent_text`, `sent_ts`, `send_mismatch` | 送信結果と照合結果 |
| `created_at`, `updated_at` | |

### チケットの状態遷移（`server/domain/ticket.ts`）

遷移は 1 つの表に書く。DB は `UPDATE ... WHERE id = ? AND status = ?` で書き換える（compare-and-set）。sync と送信が同じチケットに同時に触れても、表にない遷移は DB で失敗する。

| 今の状態 | イベント | 次の状態 |
|---|---|---|
| `drafting` | `drafted(kind=reply\|action)` | `open` |
| `drafting` | `drafted(kind=none)` | `not_needed` |
| `drafting`, `open`, `snoozed`, `not_needed` | `replied_in_slack` | `auto_done` |
| `open` | `snooze(until)` | `snoozed` |
| `snoozed` | `snooze_expired` | `open` |
| `open`, `snoozed`, `not_needed` | `dismiss` | `dismissed` |
| `not_needed` | `reopen` | `open` |
| `open`, `snoozed` | `send_started` | `sending` |
| `sending` | `send_succeeded` | `sent` |
| `sending` | `send_failed` | `open` |

`sent`、`dismissed`、`auto_done` で終わる。sync は `sending` のチケットに触れない。

### 二重送信を防ぐ

- 送信ボタンは `open` または `snoozed` を `sending` に書き換えられたときだけ `claude -p` を起動する。連打しても 2 回目の書き換えは失敗する。
- 送る前に必ず check を実行する。check は返信先の会話から、trigger より後の自分の発言を返す。同じ文面（空白の違いは無視）があれば、post せずにその `ts` で `send_succeeded` にする。check が失敗したら post せず `send_failed` にする。この判断は `domain/ticket.ts` の `afterCheck` が行う。
- post の結果のチャンネルとスレッドが入力と違う、または文面が違うときは、`sent` にしたうえで `send_mismatch` を立てる（`afterPost`）。
- サーバーの起動時に `sending` のまま残ったチケットを探す。見つけたら、check から送信をやり直す。

## sync の流れ

1. `snoozed` のうち期限が過ぎたものを `open` にする。
2. collect を実行する。初回は 3 日前から検索する。以降は前回の `searchedUntil` の 15 分前から検索する。期間を重ねるのは、検索への反映が遅れる分を取りこぼさないため。
3. `ok: false` なら、`sync_runs` に失敗を記録して終える。チケットには触れない。
4. `domain/unreplied.ts` が、trigger より後に自分（`myUserId`）の発言がない item だけをチケットにする。状態は `drafting` にする。
5. `rechecks` に自分の発言があれば、`replied_in_slack` を適用する。
6. `drafting` のチケットをまとめて draft に渡す。結果に応じて `drafted` を適用する。

## ClaudeRunner（`server/claude/runner.ts`）

`claude -p` を起動する場所はここ 1 か所だけにする。環境変数 `SHUKUDAI_CLAUDE=fake` のときは `server/claude/fake.ts` が fixtures から答えを返す。テストと画面の検証は fake で行う。本物の Slack には送らない。

## ファイルの配置

```
server/domain/      types.ts, ticket.ts, unreplied.ts（純粋関数）
server/claude/      runner.ts, fake.ts, schemas.ts（zod）
server/jobs/        collect.ts, draft.ts, send.ts, sync.ts
server/db.ts        node:sqlite、スキーマの作成
server/api.ts       Hono のルート
server/index.ts     起動、scheduler、起動時の reconcile
web/                React + Vite
prompts/            collect.md, draft.md, check.md, post.md, style.md
launchd/            plist のテンプレートと install スクリプト
```

## MVP でやらないこと

Notion、手動 ToDo、スマホからの利用、通知、Mac アプリ化、複数ワークスペース、自分が参加しているだけのスレッドの追跡。
