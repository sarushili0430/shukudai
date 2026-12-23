import { Hanamaru } from "../../ui/icons.tsx";
import { clock } from "../../ui/time.ts";
import { inboxZero, nextWake, type Inbox, type InboxZero, type Tab } from "./inbox.ts";

const EMPTY_TAB: Record<Exclude<Tab, "todo">, string> = {
	snoozed: "スヌーズした宿題は、戻る時間までここで待ちます。",
	not_needed: "AIが返信は要らないと判断したメッセージは、ここに分けて置きます。",
	done: "送信した返信と、対応不要・完了にした宿題がここに並びます。",
};

// An empty 未対応 that cannot be trusted yet, and what to say about it instead of the 花丸.
const UNSURE: Record<Exclude<InboxZero, "clear">, { title: string; body: string }> = {
	offline: { title: "オフラインです", body: "ネットワークにつながったら、自動で同期します。" },
	unsynced: { title: "まだ同期していません", body: "Slackで返信を待っているメンションとDMを集めて、ここに並べます。" },
	failing: { title: "同期できていません", body: "未対応は0件ですが、新しいメンションやDMを取り込めていないかもしれません。" },
};

export function Empty(props: { tab: Tab; inbox: Inbox; now: number; onSync: () => void }) {
	const { tab, inbox, now } = props;
	if (tab !== "todo") {
		return (
			<section className="reader empty">
				<p>{EMPTY_TAB[tab]}</p>
			</section>
		);
	}
	const zero = inboxZero(inbox.status);
	if (zero !== "clear") {
		const running = zero !== "offline" && inbox.status?.running === true;
		return (
			<section className="reader empty">
				<p className="empty-title">{UNSURE[zero].title}</p>
				<p>{UNSURE[zero].body}</p>
				<button className="primary" onClick={props.onSync} aria-busy={running || undefined}>
					{running ? "同期中…" : "今すぐ同期"}
				</button>
			</section>
		);
	}
	const wake = nextWake(inbox.items ?? []);
	return (
		<section className="reader empty zero">
			<Hanamaru />
			<p className="empty-title">宿題、ぜんぶ終わり。</p>
			<p>
				{wake
					? `スヌーズ中の${wake.count}件は、${clock(wake.at, now)}から戻ってきます。`
					: "返信を待っているメンションとDMも、ToDoもありません。"}
			</p>
		</section>
	);
}
