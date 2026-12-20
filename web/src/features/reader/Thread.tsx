import type { ReactNode } from "react";
import { tsToMs, type SlackMessage } from "../../../../server/slack.ts";
import type { Ticket } from "../../api.ts";
import { IconBubble, IconDown } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { serviceFor } from "../../ui/services.ts";
import { MENTION_ME, slackParts } from "../../ui/slackText.ts";
import { clock } from "../../ui/time.ts";
import { foldThread, isTrigger } from "../inbox/inbox.ts";

export function Thread({ ticket: t, me, now }: { ticket: Ticket; me: string | null; now: number }) {
	const { earlier, open } = foldThread(t);
	const message = (m: SlackMessage) => {
		const mine = m.userId === me;
		const author = mine ? "自分" : m.userName || m.userId;
		const trigger = isTrigger(t, m);
		return (
			<li key={m.ts} className={`msg${trigger ? " trigger" : ""}${mine ? " mine" : ""}`}>
				<span className="avatar" aria-hidden="true">{[...author][0]}</span>
				<p className="msg-head">
					<span className="msg-author">{author}</span>
					<time>{clock(tsToMs(m.ts), now)}</time>
					{trigger && t.kind !== "none" && <span className="msg-tag">{t.kind === "action" ? "依頼" : "返信先"}</span>}
				</p>
				<p className="msg-text">{messageBody(m.text, me)}</p>
			</li>
		);
	};
	return (
		<section className="thread" aria-label="Slackの会話">
			{earlier.length > 0 && (
				<details className="earlier">
					<summary>
						<IconBubble />
						前のやり取り {earlier.length}件
						<IconDown />
					</summary>
					<ol>{earlier.map(message)}</ol>
				</details>
			)}
			<ol>{open.map(message)}</ol>
		</section>
	);
}

function messageBody(raw: string, me: string | null): ReactNode {
	return slackParts(raw, me).map(({ text, url }, index) => {
		if (!url) return withMentions(text);
		const service = serviceFor(url);
		if (!service) return text;
		return (
			<span className="service-url" key={index}>
				<ServiceMark service={service} />
				{text}
			</span>
		);
	});
}

function withMentions(text: string): ReactNode {
	return text.split(MENTION_ME).flatMap((part, i) =>
		i === 0
			? [part]
			: [
					<span key={i} className="mention">
						{MENTION_ME}
					</span>,
					part,
				],
	);
}
