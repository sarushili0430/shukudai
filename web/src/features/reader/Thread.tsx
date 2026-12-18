import { useMemo, useState, type ReactNode } from "react";
import { tsToMs, type SlackMessage } from "../../../../server/slack.ts";
import type { Ticket } from "../../api.ts";
import { IconFold } from "../../ui/icons.tsx";
import { slackText } from "../../ui/slackText.ts";
import { clock } from "../../ui/time.ts";
import { foldThread, isTrigger } from "../inbox/inbox.ts";

export function Thread({ ticket: t, me, now }: { ticket: Ticket; me: string | null; now: number }) {
	const thread = useMemo(() => foldThread(t), [t]);
	const [showEarlier, setShowEarlier] = useState(false);
	const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
	const toggle = (ts: string) =>
		setUnfolded((old) => {
			const next = new Set(old);
			if (!next.delete(ts)) next.add(ts);
			return next;
		});
	const before = showEarlier ? [...thread.earlier, ...thread.recent] : thread.recent;
	const name = (m: SlackMessage) => (m.userId === me ? "自分" : m.userName || m.userId);
	const message = (m: SlackMessage, foldable: boolean) => {
		const trigger = isTrigger(t, m);
		const head = (
			<>
				<span className="msg-author">{name(m)}</span>
				<time>{clock(tsToMs(m.ts), now)}</time>
				{trigger && t.kind !== "none" && <span className="msg-tag">{t.kind === "action" ? "依頼" : "返信先"}</span>}
			</>
		);
		return (
			<li key={m.ts} className={`msg${trigger ? " trigger" : ""}${m.userId === me ? " mine" : ""}`}>
				<span className="avatar" aria-hidden="true">
					{[...name(m)][0]}
				</span>
				{foldable ? (
					<button className="msg-head" aria-expanded="true" onClick={() => toggle(m.ts)}>
						{head}
					</button>
				) : (
					<p className="msg-head">{head}</p>
				)}
				<p className="msg-text">{withMentions(slackText(m.text, me))}</p>
			</li>
		);
	};
	return (
		<ol className="thread" aria-label="スレッド">
			{!showEarlier && thread.earlier.length > 0 && (
				<li>
					<button className="earlier" onClick={() => setShowEarlier(true)}>
						<IconFold />
						以前のメッセージ {thread.earlier.length}件
					</button>
				</li>
			)}
			{before.map((m) =>
				unfolded.has(m.ts) ? (
					message(m, true)
				) : (
					<li key={m.ts}>
						<button className="fold" aria-expanded="false" onClick={() => toggle(m.ts)}>
							<span className="msg-author">{name(m)}</span>
							<span className="fold-text">{slackText(m.text, me)}</span>
							<time>{clock(tsToMs(m.ts), now)}</time>
						</button>
					</li>
				),
			)}
			{thread.open.map((m) => message(m, false))}
		</ol>
	);
}

const MENTION = "@自分";

function withMentions(text: string): ReactNode {
	const parts = text.split(MENTION);
	return parts.flatMap((part, i) =>
		i === 0
			? [part]
			: [
					<span key={i} className="mention">
						{MENTION}
					</span>,
					part,
				],
	);
}
