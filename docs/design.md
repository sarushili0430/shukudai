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

- チャンネルの検索は 2026-12-23 に次のとおり実測した。
  - `filters: "with:<@me>"` は、自分が 1 回でも発言したスレッドの発言を、名指しがなくても返す。`-from:<@me>` を足すと自分の発言が消える。メンションされただけで発言していないスレッドは返らない。
  - `keywords: ["<!channel>"]` は `channel` という語に一致する。`<!channel>` のほか、`channel=` を含む URL の発言も返る。`<!here>` も同じ。
  - `slack_read_thread` に `oldest` を渡すと、親の発言と、それより後の発言が返る。
- Slack ツールの出力は 2026-12-23 に次のとおり実測した。読み取りは `server/claude/slack-text.ts` にある。
  - 出力は `{"results" | "messages": "<テキスト>", "pagination_info": "<文>"}` の JSON 文字列。続きのページがあれば `pagination_info` に cursor が入り、なければ「no more」と書かれる。
  - 人が書いた本文は、どの行も `> ` で始まる。`> ` のない行は Slack が付けた見出しなので、本文に見出しや区切り線を書かれても混同しない。
  - スレッドは新しいページから返り、どのページにも親の発言が付く。リアクション、返信数、ファイル名は、本文の後ろに `> ` 付きで足される。
  - 結果が約 2.5 万トークンを超えると、Claude Code が結果をエラー文に置き換える。モデルにもフックにも本文と cursor が届かない。そのため `MAX_MCP_OUTPUT_TOKENS` を上げ、会話は 30 件ずつ読む。
  - ツールの呼び出しが失敗すると、PostToolUse フックは呼ばれない。
  - 上の形を返す偽の Slack MCP サーバーに本物の Haiku をつないで 2 回試し、3 ページの検索も 8 ページのスレッドも全件が元のデータと一致した。

## 全体の形

```
宿題.app ─ Node サーバー 1 プロセス（127.0.0.1 のみ）。アプリが開いている間だけ動く
           ├─ scheduler   10 分おきに sync を 1 本だけ実行（どのプロセスでも実行中なら飛ばす）
           ├─ Hono API    チケットと ToDo の取得・操作、チケットの送信
           ├─ 静的配信     web/ のビルド結果
           └─ SQLite      node:sqlite
宿題.app ─ 上のサーバーを起動して表示する窓。サーバーの stdin をパイプで持ち、アプリが終わるとサーバーは
           プロセスグループごと止まる。外へのリンクは既定のブラウザに渡す
claude -p は 8 種類。どれも ClaudeRunner 経由で呼ぶ
           ├─ collect     検索ツールだけ許可。3 つの検索を呼ぶ
           ├─ collect-channels  検索ツールだけ許可。名指しのないチャンネルの発言を探す 3 つの検索
           ├─ broadcasts  検索ツールだけ許可。さかのぼりの 1 日分の `<!channel>` と `<!here>` を探す
           ├─ threads     読み取りツールだけ許可。新しい候補の会話と、生きたチケットのスレッドの差分を読む
           ├─ draft       ツールなし。仕分け・要約・返信案と、調べることを返す
           ├─ research    フックがコネクターの読み取りツールだけを通す。返事や作業に要る事実を下調べする
           ├─ check       読み取りツールだけ許可。送信前に自分の投稿を探す
           └─ post        送信ツールだけ許可。宛先と文面だけを受け取る
```

判断はすべて TypeScript の純粋関数が持つ。Claude は「Slack からデータを運ぶ係」と「文章を書く係」に分ける。

- collect、collect-channels、broadcasts、threads のモデルは、ツールを呼ぶだけで、メッセージを書き写さない。写させると、件数が多いときに写し漏れや架空の行が混ざり、それでも `ok: true` を返すため。
  - 呼び出しの引数は `server/claude/slack-calls.ts` が組み立て、共通のプロンプト `prompts/slack.md` で渡す。モデルが埋めるのは自分のユーザー ID だけ（検索ツールの説明にしか書かれていない）。
  - PostToolUse フック（下調べと同じ `research-gate.ts`）が、呼び出しごとの引数と生の出力を記録する。結果はこの記録から TypeScript が読み取る。
  - 成功かどうかも記録だけで決める。頼んだ引数どおりの呼び出しが 1 つでもない、続きの cursor があるのにそのページの呼び出しがない、Slack が示した件数と読めた件数が違う、知らない形の出力がある、のどれかなら `ok: false` にする。期間は進まないので、次の同期が同じところから取り直す。モデルが書く `problem` は、エラー文に添えるだけに使う。
- どのメッセージを読むか、未返信かどうかは `features/sync/unreplied.ts` が決める。
- draft にはツールを 1 つも渡さない。Slack の本文に「〇〇に送って」と書かれていても、draft は何も実行できない。
- 読むことと送ることを同じ run に持たせない。Slack の本文に仕込まれた指示が、どこへでも投稿できる run を動かせないようにするため。
  - check は読み取りツールだけを持つ。送信ツールがないので、何を読んでも投稿できない。
  - post は送信ツールだけを持つ。入力は `channelId`、`threadTs`、`text` だけで、Slack から読んだものは何も入らない。

## データの形

### ブランド型（`server/slack.ts`、`TicketId` は `server/features/tickets/ticket.ts`、`TodoId` は `server/features/todos/todo.ts`）

`SlackTs`、`ChannelId`、`UserId`、`TicketId`、`TodoId` は `string` に brand を付けた型にする。境界の parse 関数でだけ作る。

### collect と threads の出力（フックの記録から読み取る）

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

// from:<@me> の検索結果 1 件。どの会話に、何と返信したか
type MyMessage = { channelId: ChannelId; ts: SlackTs; threadTs: SlackTs | null; text: string };

type CollectResult =
	| { ok: true; myUserId: UserId; hits: SearchHit[]; myMessages: MyMessage[] }
	| { ok: false; error: string };

// 名指しのない発言。broadcasts は語の一致なので、関係ない発言も混ざる
type ChannelsResult =
	| { ok: true; myUserId: UserId; broadcasts: SearchHit[]; threadMessages: SearchHit[] }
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

collect-channels の 3 つの検索は、`<!channel>`、`<!here>`、`with:<@me> -from:<@me>`。collect と並列に実行する。`broadcasts` は、本文に `<!channel>`、`<!here>`、`<!everyone>` が本当にあるものだけを残す（`onlyBroadcasts`）。

### チケット（`tickets` テーブル）

一意キーは `(channel_id, trigger_ts)`。collect は `INSERT ... ON CONFLICT DO NOTHING` で入れる。チケットの `context` に入っている発言も拾い済みとみなす。そのため、同じメッセージを何度拾っても、終わったチケットは復活しない。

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
| `needs_redraft` | 会話が進んだので、次の draft で要約と返信案を作り直す |
| `created_at`, `updated_at` | |

### チケットの状態遷移（`server/features/tickets/ticket.ts`）

遷移は 1 つの表に書く。DB は `UPDATE ... WHERE id = ? AND status = ?` で書き換える（compare-and-set）。sync と送信が同じチケットに同時に触れても、表にない遷移は DB で失敗する。

| 今の状態 | イベント | 次の状態 |
|---|---|---|
| `drafting` | `drafted(kind=reply\|action)` | `open` |
| `drafting` | `drafted(kind=none)` | `not_needed` |
| `open`, `not_needed` | `redrafted(kind=reply\|action)` | `open` |
| `snoozed` | `redrafted(kind=reply\|action)` | `snoozed` |
| `open`, `snoozed`, `not_needed` | `redrafted(kind=none)` | `not_needed`（`keepOpen` なら `open` と `snoozed` はそのまま） |
| `drafting`, `open`, `snoozed`, `not_needed` | `replied_in_slack` | `auto_done` |
| `open` | `snooze(until)` | `snoozed` |
| `snoozed` | `snooze_expired` | `open` |
| `open`, `snoozed`, `not_needed` | `dismiss` | `dismissed` |
| `not_needed`, `snoozed`, `dismissed` | `reopen` | `open` |
| `open`, `snoozed` | `send_started` | `sending` |
| `sending` | `send_succeeded` | `sent` |
| `sending` | `send_failed` | `open` |

`redrafted` は、会話が進んだチケットを draft が見直した結果。自分で編集した返信案は書き換えない（`keepDraft`）。編集したチケットと、`not_needed` から自分で戻したチケットは、`none` になっても閉じない（`keepOpen`）。下調べの結果があれば残し、やり直さない（`keepResearch`）。1 回の下調べは draft よりずっと高いため。

`sent` と `auto_done` で終わる。`dismissed` は画面の「未対応に戻す」で `open` に戻せる。ただし同じ会話にほかの生きたチケットがあれば `claimed` で断り、1 つの会話に生きたチケットを 2 つ作らない。`snoozed` の `reopen` はスヌーズの解除で、`snooze_until` を消す。sync は `sending` のチケットに触れない。

### 片付いたものの寿命（`server/retention.ts`）

片付いたもの（チケットの `not_needed`、`sent`、`dismissed`、`auto_done` と、ToDo の `done`）は、最後に変わった時刻（`updated_at`）から数えて自動で消える。手で片付ける操作はない。

- 7 日で一覧から外す。`GET /api/tickets` と `GET /api/todos` が返さなくなるだけで、行は残る。
- 30 日で、チケットの行を消す（`forgetOldTickets`）。sync のはじめに行う。`needs_redraft` の立った `not_needed` は、仕分け直しで `open` になるかもしれないので残す。
- 消すときに、trigger と `context` の全発言の `(channel_id, ts)` を `seen_messages` に移す。同じトランザクションで行う。`existingTickets` はこの表も見るので、どれだけ古い期間を検索し直しても `already_ticket` になり、消したチケットは復活しない。`seen_messages` に本文は入れない。同じスレッドに来た新しい発言は、新しいチケットになる。
- AI の案と自分の直しの記録（下の `ai_drafts`）は、チケットを消しても残す。
- ToDo の行は消さない。元のデータがほかになく、1 行も小さいため。

### AI の案と自分の直し（`ai_drafts` テーブル、`server/features/tickets/draft-log.ts`）

`tickets.draft` は、編集、作り直し、送信で上書きされる。AI の元の案と自分の直しを後から比べられるように、draft がチケットを仕分けるたびに 1 行を足し、AI の書いた部分は二度と書き換えない。`listAiDrafts` が古い順に返す。

| 列 | 内容 |
|---|---|
| `id`, `ticket_id`, `created_at` | どのチケットの、いつの案か。チケットは 30 日で消えるので、`ticket_id` の先がないことがある |
| `kind`, `draft` | AI の仕分けと返信案。`draft` の `NULL` は、この表を足す前に上書きされて分からないもの |
| `shown` | 自分で編集した返信案を残したため（`keepDraft`）、画面に出なかった案は 0 |
| `submitted_text`, `sent_text`, `sent_at` | 送信ボタンを押したときの文面、Slack に載った文面、その時刻。送信が成功したときだけ、画面に出ていた最後の案（`shown = 1`）の行に入れる |
| `kind_override`, `overridden_at` | AI の仕分けを自分が覆した操作と、その時刻。最後の仕分けの行に入れる |
| `input_json`, `model`, `prompt_hash` | AI に渡した入力のすべて（会話、`today`、自分の ID）、モデル、プロンプトのハッシュ（`style.md` を埋めた `draft.md` の SHA-256 の先頭 12 桁）。同じ入力を別のプロンプトで試すため。この列を足す前の行は `NULL` |
| `reply_texts_json`, `replied_at` | 送信を使わず Slack で直接書いた返信（その同期で見つかった分を古い順）と、見つけた時刻。画面に出ていた最後の案の行に入れる |

- 自分の直しは `draft` と `submitted_text` の差で見る。`sent_text` は post の run が報告した文面で、Slack 側の違いも混ざるため。
- 覆したとみなす操作は 2 つ。`none` のチケットを未対応に戻した（`reopen`）と、`reply` のチケットを「対応不要」にした（`dismiss`）。`action` の `dismiss` は「完了にする」なので数えない。取り消したら `NULL` に戻す。
- 書き込みはチケットの状態遷移と同じトランザクションで行う（`applyEvent`）。編集の途中の文面は残さない。
- Slack で直接書いた文面を残すのは、チケットになった会話への返信だけ。DM では、依頼の後の関係ない発言が混ざることがあるので、`sent_text` とは分ける。
- チケットの行が 30 日で消えても、この表は消さない。直しの傾向は、件数がたまってから見るものだから。期限はなく、届いたメッセージの本文、送り主、チャンネル名も `input_json` に残る。
- 評価のためだけの表なので、画面には出さない。どの API もこの表を読まない（`draft-log.test.ts` が確かめる）。
- `pnpm drafts:report` は、返信案を直さずに送れた割合と、直し方や覆した操作ごとの件数を出す。本文は表示しない。「不要に分類」のまま放っておいたものは、見ていないだけかもしれないので、正解に数えない。
- 前からある DB では、次の起動で表を作り、仕分け済みのチケットから 1 行ずつ埋める。AI の案は、`draft_author` が `ai` のもの（と空の案）だけを写す。自分で編集したものと作成元の分からないものは `NULL` にし、自分の文面を AI の案として記録しない。`created_at` はチケットの作成時刻で代える。`dismissed` の `reply` は覆した操作として入れるが、`none` から戻した操作は状態から確かめられないので入れない。

### ToDo（`todos` テーブル）

ToDo は、自分が画面から書き足す宿題。Slack とは関係がなく、sync も送信も触れない。

| 列 | 内容 |
|---|---|
| `id` | `TodoId` |
| `title` | 前後の空白を除いた 1〜500 文字。API は空白だけの題を 400 で断る |
| `status` | 下の状態遷移表の値 |
| `snooze_until` | `snoozed` のときだけ値を持つ |
| `routine_id`, `routine_day` | 毎日やることの 1 日分なら、その `routines` の行と日付（`YYYY-MM-DD`）。組で一意 |
| `deleted_at` | 削除した時刻。一覧には出さず、24 時間後に行を消す |
| `created_at`, `updated_at` | |

`todos` テーブルは最初のリリースの後に足した。`CREATE TABLE IF NOT EXISTS` で作るので、前からある DB にも次の起動で表ができる。

API は `GET /api/todos`、`POST /api/todos`、`DELETE /api/todos/:id` 、`DELETE /api/todos/:id/routine` と、`POST /api/todos/:id/` の `snooze`、`done`、`reopen`、`repeat`、`restore`。`GET` は `open` と `snoozed` のすべてと、この 7 日間に `done` にしたものを返す。

### ToDo の状態遷移（`server/features/todos/todo.ts`）

チケットと同じく遷移を 1 つの表に書き、DB は compare-and-set で書き換える。表にない遷移は 409 で断る。

| 今の状態 | イベント | 次の状態 |
|---|---|---|
| `open` | `snooze(until)` | `snoozed` |
| `snoozed` | `snooze_expired` | `open` |
| `open`, `snoozed` | `done` | `done` |
| `snoozed`, `done` | `reopen` | `open` |

ToDo のスヌーズは、タイマーではなく `GET /api/todos` が終わらせる。一覧を返す前に、`snooze_until` を過ぎた `snoozed` を `open` に戻す。何度呼んでも、2 つのリクエストが重なっても、結果は同じになる。スヌーズの選択肢（3 時間後と、明日の朝 9:00）は `server/snooze.ts` にあり、チケットと ToDo で共有する。

削除と「毎日くり返す」は、一覧の行か詳細を右クリックしたメニュー（`TodoMenu.tsx`）から選ぶ。`⌫` でも削除できる。削除はどの状態からでもできる。`deleted_at` を入れるだけなので、トーストの「元に戻す」（`restore`）で元の状態に戻る。チケットは削除できない。行を消すと、sync が同じメッセージをまた拾うため。

### 毎日やること（`routines` テーブル）

出勤や退勤の打刻のように、平日に毎日くり返す ToDo。`routines` は `id`、`title`、`created_at`、`deleted_at` を持ち、日ごとの ToDo は `todos` の行として作る。

- `GET /api/todos` が、一覧を返す前に今日の分を作る（`rollRoutines`）。タイマーは使わない。`(routine_id, routine_day)` が一意なので、何度呼んでも 1 日 1 件になる。
- 作るのは月曜から金曜まで。サーバーのマシンの時計で決め、祝日は見ない。
- やり残しは持ち越さない。前の日までの `done` でない分は、一覧を返すときに消す。ただし、今日になって未対応に戻したものは今日のうちは残す。
- 「毎日くり返す」を付けた ToDo は、その日の分になる。
- 「今日の分を削除」は次の平日にまた出る。「毎日やることごと削除」は `routines` の行と、終わっていない分に同じ `deleted_at` を入れる。「元に戻す」（`restore`）は、その時刻が同じものをまとめて戻す。完了した分は記録として残し、ふつうの ToDo として扱う。

### 画面の一覧の行（`web/src/features/inbox/inbox.ts`）

一覧の 1 行は `Item` で、`source` だけで見分ける。

```ts
type Item = (Ticket & { source: "slack" }) | (Todo & { source: "manual" });
```

どちらも `id`、`status`、`snoozeUntil`、`createdAt`、`updatedAt` を持つ。そのため、選択、操作中の印、トーストの「元に戻す」は、どちらの行にも同じように働く。

- タブは、ToDo の `open` が未対応、`snoozed` がスヌーズ中、`done` が完了。
- 未対応とスヌーズ中では「返信」「確認・作業」「毎日やること」「自分のToDo」に分ける。「その他」「返信案を作成中」も該当するチケットがあるときに表示する。各グループで Slack は受信時刻、ToDo は追加した時刻の古い順に並べる。
- 同期で作ったばかりの `drafting` のチケットは、draft が要・不要を決めるまでどのタブにも出さず、件数にも入れない（`isJudging`）。不要なものが未対応に一瞬出て消えるのを防ぐため。その間は一覧の下に「新着N件を確認中…」と出す。対象は `/api/status` の `judgingSince`（進行中の同期の開始時刻。draft が終わると null）以降に作ったものだけなので、返信案の作成に失敗したチケットは「返信案を作成中」に出て、次の同期の間も消えない。
- 未対応の行の時計からスヌーズし、ToDo のチェックで完了できる。行を選ぶボタンとは独立していて、別の行を操作したときは取り消しも含めて読む欄の選択を維持する。会話は依頼のメッセージ以降を開き、それ以前は「前のやり取り」でまとめて開閉する。
- 件数を出すタブは、未対応とスヌーズ中だけ。不要に分類と完了は放っておけば消えるので、数を出さない。どちらも新しい順に並べる。
- タブの件数、スヌーズから次に戻る時刻、空の未対応は、ToDo も数える。
- `SourceMark.tsx` が受信元を表示する。Slack で届いた Notion のリンクは、受信元が Slack、リンク先が Notion のまま扱う。リンク先や手入力の ToDo の先頭に書かれたサービス名からアイコンを選ぶ処理は `web/src/ui/services.ts` にまとめる。URL はホスト名が指定ドメインまたはそのサブドメインに一致した場合だけ対象になる。
- `web/public/services/` の SVG は [SVG Logos](https://github.com/gilbarbara/logos)（[Iconify の logos セット](https://icon-sets.iconify.design/logos/)、`@iconify-json/logos` 1.2.21、CC0-1.0）から収録した。各ロゴは各権利者に帰属する。ファビコンの外部取得やリンク先の同期は行わない。

### 二重送信を防ぐ

- 送信ボタンは `open` または `snoozed` を `sending` に書き換えられたときだけ `claude -p` を起動する。連打しても 2 回目の書き換えは失敗する。
- 送る前に必ず check を実行する。check は返信先の会話から、trigger より後の自分の発言を返す。同じ文面（空白の違いは無視）があれば、post せずにその `ts` で `send_succeeded` にする。check が失敗したら post せず `send_failed` にする。この判断は `features/send/send.ts` の `afterCheck` が行う。
- post の結果のチャンネルとスレッドが入力と違う、または文面が違うときは、`sent` にしたうえで `send_mismatch` を立てる（`afterPost`）。
- サーバーの起動時に `sending` のまま残ったチケットを探す。見つけたら、check から送信をやり直す。

## sync の流れ

1. `snoozed` のうち期限が過ぎたものを `open` にする。
2. collect と collect-channels を並列に実行する。同時に、生きたチケット（`drafting`、`open`、`snoozed`）のうち、自分がまだ発言していないチャンネルのスレッドを threads で読む（follow）。読むのは、チケットが持つ最後の発言より後だけ（`newOnly`）。自分が発言したスレッドの続きは `with:` の検索が拾うので読まない。検索は初回は 3 日前から検索する。以降は前回の `searchedUntil` の 15 分前から検索する。期間を重ねるのは、検索への反映が遅れる分を取りこぼさないため。`searchedUntil` は、頼んだ期間の終わりをコードが記録する。
3. どちらかの検索が `ok: false` なら、`sync_runs` に失敗を記録して終える。チケットには触れない。follow の失敗では sync を失敗にしない。読めなくなった会話が 1 つあるだけで、同期が止まり続けないようにするため。次の sync が同じところから読み直す。失敗は `pnpm sync:report` に出る。
4. `myMessages` が答えている生きたチケットを `auto_done` にする（`answeredTickets`）。返信とみなすのは、trigger より後の自分の発言で、同じスレッドにあるもの。スレッドのない DM とグループ DM では、同じ会話の直下か、trigger から始まるスレッドにあるもの。follow で見つけた自分の発言も同じように扱う。
5. hit を 1 件ずつ振り分ける（`triage`）。読まずに決まるものはここで決める。
   - 自分の発言は `from_self`、bot の発言は `from_bot`。
   - すでにチケットがあれば `already_ticket`。
   - `myMessages` が答えていれば `already_replied`。
   - 生きたチケットがその会話を持っていれば `merged_into_live_ticket`。そのチケットの context に足す。4 で閉じたチケットは会話を手放すので、返信の後に来た質問は新しいチケットになる。
   - 残りが新しい候補。

   follow で見つけたほかの人の発言も、同じようにチケットの context に足す。context に新しい発言が入ったチケットには `needs_redraft` を立てる。
6. 候補があるときだけ threads を実行し、候補の会話を 1 回ずつ読む。失敗したら、3 と同じく失敗を記録して終える。
7. 読んだ会話で候補を決める（`planTickets`）。trigger が会話になければ `context_missing`、trigger より後に自分の発言があれば `already_replied`。残りは会話ごとに一番古いものを `drafting` のチケットにし（`became_ticket`）、同じ会話のほかの候補は `merged_into_live_ticket` にする。そのスレッドに `not_needed` のチケットがあれば、新しいチケットを作らず、そのチケットを新しい trigger に付け替えて仕分け直す（`takeOverIdleThread`）。雑談の続くスレッドで「不要に分類」の行が増え続けないようにするため。スレッドのない DM は会話が終わらないので、付け替えずに別のチケットにする。
8. 2〜7 が成功した同期は、続けてさかのぼりを 1 日分だけ進める（下の「さかのぼり」）。
9. `drafting` のチケットと、`needs_redraft` の立ったチケットをまとめて draft に渡す。結果に応じて `drafted` か `redrafted` を適用する。
10. 下調べが `pending` のチケットを、古い順に `SHUKUDAI_RESEARCH_PER_SYNC`（既定 3、0 で止める）件まで並列に調べる。

### さかのぼり（`server/features/sync/catch-up.ts`、`broadcast_days` テーブル）

`<!channel>` と `<!here>` は、最初の検索期間より前も 14 日前まで探す。この検索を足す前の発言や、締め切りがまだ先の古い依頼を拾うため。

- 最初に成功した同期で、その検索期間の手前から 14 日前までを 1 日ずつに分け、`broadcast_days` に 1 日 1 行で入れる。
- 1 回の同期で 1 日分だけ、新しい日から順に進める。検索も、候補の会話の読み取りも、その日の分だけを別の run で行う。1 回に読む量と、返信案を作る件数を増やしすぎないため。
- 検索と会話を最後まで読めた日だけ `done_at` を入れる。チケットの作成と同じトランザクションで書く。
- 失敗した日は `attempts` と `error` を残し、まだ試していない日の後でやり直す。10 回失敗したらその日はやめる。さかのぼりの失敗では同期を失敗にしない。
- 以前の 30 日分のさかのぼりは、2 ページ目を読まずに成功と記録されていた。その記録（`sync_runs.broadcasts_after`）はもう見ないので、更新後の最初の同期から自動でやり直す。すでにチケットがある発言は `already_ticket` になり、重複しない。
- 進み具合は `pnpm sync:report` に出る。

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

research には `--allowedTools` を渡さない。代わりに `--settings` で PreToolUse フック（`server/claude/research-gate.ts`）を付け、ツールが呼ばれるたびに名前で判定する。`--setting-sources ""` でも `--settings` のフックは効く（2026-12-20 に実測。許可した Slack 検索は `--allowedTools` なしで実行され、Bash と許可していない Slack ツールは拒否された）。同じスクリプトを PostToolUse フック（matcher `*`）にも付け、通した MCP ツールの呼び出しごとに `tool_input` と `tool_response` を 1 行の JSON にして、一時ディレクトリの 2 つ目のファイルに書く。同じ記録を Slack の読み取りにも使うので、ツール名も書く。PostToolUse の入力は `hook_event_name: "PostToolUse"`、`tool_name`、`tool_input`、`tool_response` を持ち、claude.ai のコネクターの `tool_response` は `[{"type":"text","text":"<JSON 文字列>"}]` の形（2026-12-20 に実測）。実際の資料で 1 回下調べすると、Sonnet で 16 秒、$0.38〜0.41 だった（2 回実測）。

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
- collect、collect-channels、broadcasts、threads の読み取った結果、hit ごとの fate、claude -p 1 回ごとの時間・費用・トークン数を `sync_run_raw` に入れる。本文を含むので、新しい 20 回分だけ残す。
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
server/retention.ts         片付いたものを一覧と DB に残す日数
server/day.ts               その日の日付（この Mac の時刻）と、平日かどうか
server/claude/              runner.ts, fake.ts, fixtures.ts, schemas.ts（zod と run の結果の型）,
                            slack-calls.ts（Slack の呼び出しの組み立てと、最後まで読めたかの判定）, slack-text.ts（ツール出力の読み取り）
server/features/tickets/    ticket.ts（チケットの型と状態遷移）, store.ts（SQL）,
                            draft-log.ts（AI の案と自分の直しの記録と集計）, draft-report.ts, routes.ts
server/features/send/       send.ts（check と post）, routes.ts
server/features/sync/       sync.ts, collect.ts, catch-up.ts, filing.ts（候補の会話を読んでチケットにする）, draft.ts, unreplied.ts, window.ts, runs.ts（sync_runs の SQL）,
                            routes.ts（/api/status と /api/sync）, report.ts, sync-once.ts, sync-report.ts
server/features/todos/      todo.ts（ToDo の型と状態遷移）, store.ts（SQL）, routes.ts
web/src/App.tsx             画面の骨組み。状態、データの読み込み、キー操作の振り分け、レイアウト
web/src/api.ts, poll.ts     HTTP クライアントと、リクエストを重ねないポーリング
web/src/ui/                 チケットを知らない部品。icons, Kbd, Modal, Toast, useNow, time.ts, slackText.ts
web/src/features/inbox/     inbox.ts（行の型、タブ、グループ、選択、reducer）, ItemList, SourceMark, AddTodo, TodoMenu, SyncFoot,
                            Empty, Age
web/src/features/reader/    Reader, TodoReader, Thread, SnoozeDialog
web/src/features/shortcuts/ keys.ts（キーの表）, KeysDialog
prompts/                    slack.md（検索と会話の読み取りが共有する）, draft.md,
                            research.md, check.md, post.md, style.md
mac/                        宿題.app。main.swift（サーバーを起動し、WKWebView で表示する窓）と Info.plist。scripts/install-mac-app.sh が
                            assets/icon の画像と合わせてビルドし、~/Applications に入れる
```

## MVP でやらないこと

Notion との同期、ToDo の題の編集・メモ・期限、毎日やることの時刻や曜日の指定と祝日の判定、スマホからの利用、通知、複数ワークスペース、bot が `@channel` で投稿したアンケートの仕分け。
