// Demo workspace for SHUKUDAI_CLAUDE=fake. Timestamps are relative to startup so elapsed times look real.
import { parseChannelId, parseSlackTs, parseUserId, type UserId } from "../slack.ts";
import type { FakeMessage, FakeSlack } from "./fake.ts";

const ME = parseUserId("U0FAKEUSER1");
const SATO = parseUserId("U01SATO");
const TANAKA = parseUserId("U02TANAKA");
const SUZUKI = parseUserId("U03SUZUKI");
const TAKAHASHI = parseUserId("U04TAKAHASHI");
const BOT = parseUserId("B05CAL");

const NAMES = new Map<UserId, string>([
	[ME, "自分"],
	[SATO, "佐藤 健"],
	[TANAKA, "田中 美咲"],
	[SUZUKI, "鈴木 翔太"],
	[TAKAHASHI, "高橋 由紀"],
	[BOT, "Googleカレンダー"],
]);

const DEV = parseChannelId("C10DEVBACKEND");
const PRODUCT = parseChannelId("C11PRODUCT");
const GENERAL = parseChannelId("C12GENERAL");
const INFRA = parseChannelId("C13INFRA");
const DM_TANAKA = parseChannelId("D20TANAKA");
const DM_TAKAHASHI = parseChannelId("D21TAKAHASHI");
const DM_CAL = parseChannelId("D22CALENDAR");
const GROUP = parseChannelId("G30ESTIMATE");

export function demoSlack(now: number): FakeSlack {
	let seq = 0;
	const at = (minutesAgo: number) =>
		parseSlackTs(`${Math.floor(now / 1000) - minutesAgo * 60}.${String(++seq).padStart(6, "0")}`);
	const m = (
		channelId: FakeMessage["channelId"],
		userId: UserId,
		minutesAgo: number,
		text: string,
		extra: Partial<FakeMessage> = {},
	): FakeMessage => ({
		ts: at(minutesAgo),
		channelId,
		threadTs: null,
		userId,
		userName: NAMES.get(userId)!,
		text,
		isBot: userId === BOT,
		...extra,
	});

	const prParent = m(DEV, SATO, 2 * 24 * 60, "決済APIのリトライ処理を入れ直しました。PR #482 です。");
	const answered = m(DEV, TAKAHASHI, 6 * 60, "<@U0FAKEUSER1> ステージングのデプロイ止まってます？", { mentionsMe: true });
	const myQuestion = m(PRODUCT, ME, 3 * 60, "オンボーディングの画面、A案とB案どちらがいいと思いますか？");
	const messages: FakeMessage[] = [
		prParent,
		m(DEV, SUZUKI, 2 * 24 * 60 - 30, "テスト追加ありがとうございます！", { threadTs: prParent.ts }),
		m(DEV, SATO, 26 * 60, "<@U0FAKEUSER1> 時間あるときにこのPRのレビューお願いできますか？金曜リリースに入れたいです。", {
			threadTs: prParent.ts,
			mentionsMe: true,
			draftHint: {
				kind: "reply",
				summary: "PR #482（決済APIのリトライ）のレビュー依頼。金曜リリース希望",
				draft: "承知しました！今日中に見てコメントしますね。",
			},
		}),
		m(INFRA, SUZUKI, 8 * 60, "<@U0FAKEUSER1> 本番DBのバックアップ設定、保持期間が *7日* になっているので確認お願いします🙏\n• 対象: `prod-main`\n• 設定画面: https://console.aws.amazon.com/rds/home?region=ap-northeast-1#database:id=prod-main;is-cluster=false;tab=maintenance-and-backups\n> 監査では _30日以上_ が必要と言われています", {
			mentionsMe: true,
			draftHint: {
				kind: "action",
				summary: "本番DBのバックアップ保持期間（7日）の確認依頼",
				draft: "確認します。設定を見て、変更が必要ならこのスレッドで相談させてください。",
			},
		}),
		m(PRODUCT, TANAKA, 5 * 60, "<@U0FAKEUSER1> 仕様書の料金表、最新版の数値に更新しておいてもらえますか？来週の顧客向け説明で使います。\n<https://www.notion.so/example/pricing|仕様書>", {
			mentionsMe: true,
			draftHint: {
				kind: "action",
				summary: "仕様書の料金表を最新の数値に更新する",
				draft: "承知しました。今週中に更新して、終わったらここでお知らせします。",
			},
		}),
		m(PRODUCT, TAKAHASHI, 90, "<@U0FAKEUSER1> 年間プランの割引率、前回の検討で結局どうなったか調べてまとめてもらえますか？金曜の定例で話したいです。", {
			mentionsMe: true,
			draftHint: {
				kind: "action",
				summary: "年間プランの割引率について、前回の検討結果をまとめる",
				draft: "承知しました。前回の検討をまとめて、木曜中にここで共有します。",
				research: "年間プランの割引率について、前回の検討でどう扱われたか。その経緯と根拠資料",
			},
			researchHint: {
				ok: true,
				searched: ["slack", "drive"],
				findings:
					"年間プランの割引率は、11/28 の料金検討会で「月額×12 の **15% 引き**」と仮に置かれています。正式に決めるのは競合 2 社の改定を見てから、という扱いで、その後の議論は資料に見当たりません。\n\n- 20% 案も出ましたが、粗利が目標の 40% を下回るとして見送られています。\n- 料金シミュレーションでは、15% 引きのときの粗利は 42% です。",
				docs: [
					{
						title: "料金検討会 議事録 2026-11-28",
						url: "https://docs.google.com/document/d/fake-pricing-minutes/edit",
						source: "drive",
					},
					{
						title: "#product のスレッド「年間プランどうする？」",
						url: "https://fake.slack.com/archives/C11PRODUCT/p1764300000000100",
						source: "slack",
					},
					{
						title: "料金シミュレーション.xlsx",
						url: "https://docs.google.com/spreadsheets/d/fake-pricing-sim/edit",
						source: "drive",
					},
				],
			},
		}),
		m(DM_TANAKA, TANAKA, 3 * 60, "明日の打ち合わせ、14時からに変更できますか？", {
			draftHint: {
				kind: "reply",
				summary: "明日の打ち合わせを14時開始に変更できるか",
				draft: "大丈夫です！14時からで調整しますね。",
			},
		}),
		m(DM_TANAKA, TANAKA, 3 * 60 - 1, "先方の都合で午前が難しくなってしまって…"),
		m(GROUP, SUZUKI, 50, "<@U0FAKEUSER1> 見積もりの件、先方への返答どうしましょう？今日中に返したいです。", {
			draftHint: {
				kind: "reply",
				summary: "見積もりへの先方返答の方針相談。今日中に返したい",
				draft: "金額はこのままで、納期だけ1週間後ろ倒しの案で返してもらえると助かります。",
			},
		}),
		m(GENERAL, SATO, 4 * 60, "<!channel> 来週12/25(金)は全社会議のため、15時以降の打ち合わせは入れないようお願いします。", {
			draftHint: { kind: "none", summary: "12/25 全社会議のお知らせ（15時以降は予定を入れない）", draft: "" },
		}),
		m(GENERAL, TAKAHASHI, 150, "<!channel> 忘年会の出欠アンケートです。金曜までに全員回答をお願いします！\nhttps://docs.google.com/forms/d/fake-party/viewform", {
			draftHint: { kind: "action", summary: "忘年会の出欠アンケートに金曜までに回答する", draft: "回答しました！" },
		}),
		myQuestion,
		m(PRODUCT, TANAKA, 30, "B案がいいと思います！ちなみに、いつ頃出せそうですか？", {
			threadTs: myQuestion.ts,
			draftHint: { kind: "reply", summary: "B案に賛成。いつ頃出せるかの質問", draft: "ありがとうございます！〇〇頃に出せる見込みです。" },
		}),
		m(INFRA, SUZUKI, 25, "<@U0FAKEUSER1> お願いされていた権限、付けておきました！", {
			mentionsMe: true,
			draftHint: { kind: "reply", summary: "頼んだ権限の付与が完了。お礼を伝える", draft: "権限の付与、ありがとうございます！" },
		}),
		m(DM_TAKAHASHI, TAKAHASHI, 40, "昨日の資料ありがとうございました！助かりました。", {
			draftHint: { kind: "none", summary: "資料へのお礼", draft: "" },
		}),
		m(DM_CAL, BOT, 20, "リマインダー: 15:00 週次定例"),
		answered,
		m(DEV, ME, 6 * 60 - 5, "止まってないです、いま再実行しました！", { threadTs: answered.ts }),
	];

	return {
		me: ME,
		myName: NAMES.get(ME)!,
		channels: [
			{ id: DEV, name: "dev-backend", kind: "channel" },
			{ id: PRODUCT, name: "product", kind: "channel" },
			{ id: GENERAL, name: "general", kind: "channel" },
			{ id: INFRA, name: "infra", kind: "channel" },
			{ id: DM_TANAKA, name: "田中 美咲", kind: "dm" },
			{ id: DM_TAKAHASHI, name: "高橋 由紀", kind: "dm" },
			{ id: DM_CAL, name: "Googleカレンダー", kind: "dm" },
			{ id: GROUP, name: "鈴木 翔太, 高橋 由紀", kind: "group_dm" },
		],
		messages,
	};
}
