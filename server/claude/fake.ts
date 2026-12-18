// In-memory Slack standing in for claude -p when SHUKUDAI_CLAUDE=fake, and in tests.
// Nothing here reaches the network.
import { replyTarget, sameText } from "../domain/ticket.ts";
import {
	compareTs,
	parseSlackTs,
	type ChannelId,
	type ChannelKind,
	type CollectedItem,
	type DraftOutput,
	type SlackMessage,
	type SlackTs,
	type UserId,
} from "../domain/types.ts";
import type { ClaudeRunner, Run } from "./runner.ts";

export type FakeChannel = { id: ChannelId; name: string; kind: ChannelKind };

export type FakeMessage = SlackMessage & {
	channelId: ChannelId;
	threadTs: SlackTs | null;
	mentionsMe?: boolean;
	// What the fake draft run answers for a ticket triggered by this message.
	draftHint?: Omit<DraftOutput, "ticketId">;
};

export type FakeSlack = { me: UserId; myName: string; channels: FakeChannel[]; messages: FakeMessage[] };

export type FakeControls = {
	failCollect: boolean;
	// Collect succeeds this many times, then fails. null means never.
	failCollectAfter: number | null;
	failSend: boolean;
	sendDelayMs: number;
	// Lets a test make Slack store something other than what was sent.
	mangleSent: ((text: string) => string) | null;
};

export type FakeRunner = ClaudeRunner & {
	slack: FakeSlack;
	controls: FakeControls;
	calls: { collect: number; draft: number; send: number };
	post(message: Omit<FakeMessage, "ts">): FakeMessage;
};

const strip = ({ ts, userId, userName, text, isBot }: FakeMessage): SlackMessage => ({ ts, userId, userName, text, isBot });

const ran = <R>(result: R): Run<R> => ({ result, costUsd: 0, durationMs: 0 });

export function createFakeRunner(slack: FakeSlack, controls: Partial<FakeControls> = {}, now = Date.now): FakeRunner {
	const ctl: FakeControls = {
		failCollect: false,
		failCollectAfter: null,
		failSend: false,
		sendDelayMs: 0,
		mangleSent: null,
		...controls,
	};
	const calls = { collect: 0, draft: 0, send: 0 };
	let seq = 0;

	const channel = (id: ChannelId) => {
		const c = slack.channels.find((ch) => ch.id === id);
		if (!c) throw new Error(`fake slack has no channel ${id}`);
		return c;
	};

	// Same grouping as replyTarget: a thread, a top-level channel message with its replies, or a whole DM.
	const conversation = (channelId: ChannelId, root: SlackTs | null) =>
		slack.messages
			.filter((m) => m.channelId === channelId && (root === null ? m.threadTs === null : m.ts === root || m.threadTs === root))
			.sort((a, b) => compareTs(a.ts, b.ts));

	const rootOf = (m: FakeMessage) =>
		replyTarget({ channelId: m.channelId, channelKind: channel(m.channelId).kind, threadTs: m.threadTs, triggerTs: m.ts }).threadTs;

	const post: FakeRunner["post"] = (message) => {
		const ts = parseSlackTs(`${Math.floor(now() / 1000)}.${String(++seq).padStart(6, "0")}`);
		const full = { ...message, ts };
		slack.messages.push(full);
		return full;
	};

	return {
		slack,
		controls: ctl,
		calls,
		post,

		async collect(input) {
			calls.collect++;
			const exhausted = ctl.failCollectAfter !== null && calls.collect > ctl.failCollectAfter;
			if (ctl.failCollect || exhausted) return ran({ ok: false, error: "Slack connector unreachable (fake)" });
			const items: CollectedItem[] = slack.messages
				.filter((m) => {
					const sec = Number(m.ts.split(".")[0]);
					const addressed = channel(m.channelId).kind !== "channel" || m.mentionsMe === true;
					return sec >= input.afterSec && sec <= input.beforeSec && m.userId !== slack.me && addressed;
				})
				.map((m) => {
					const ch = channel(m.channelId);
					return {
						channelId: m.channelId,
						channelName: ch.name,
						channelKind: ch.kind,
						triggerTs: m.ts,
						threadTs: m.threadTs,
						permalink: `https://fake.slack.com/archives/${m.channelId}/p${m.ts.replace(".", "")}`,
						authorName: m.userName,
						context: conversation(m.channelId, rootOf(m)).map(strip),
					};
				});
			const rechecks = input.rechecks.map((r) => ({
				ticketId: r.ticketId,
				messagesAfterTrigger: conversation(r.channelId, replyTarget(r).threadTs)
					.filter((m) => compareTs(m.ts, r.triggerTs) > 0)
					.map(strip),
			}));
			return ran({ ok: true, myUserId: slack.me, searchedUntil: input.beforeSec, items, rechecks });
		},

		async draft(input) {
			calls.draft++;
			const drafts = input.tickets.map((t) => {
				const hint = slack.messages.find((m) => m.ts === t.triggerTs)?.draftHint;
				return {
					ticketId: t.ticketId,
					kind: hint?.kind ?? ("reply" as const),
					summary: hint?.summary ?? `${t.authorName}さんからの連絡`,
					draft: hint?.draft ?? "確認します。少々お待ちください。",
				};
			});
			return ran({ ok: true, drafts });
		},

		async send(input) {
			calls.send++;
			if (ctl.sendDelayMs > 0) await new Promise((r) => setTimeout(r, ctl.sendDelayMs));
			if (ctl.failSend) return ran({ ok: false, error: "Slack send failed (fake)" });
			const already = conversation(input.channelId, input.threadTs).find(
				(m) => m.userId === slack.me && compareTs(m.ts, input.triggerTs) > 0 && sameText(m.text, input.text),
			);
			if (already) return ran({ ok: true, outcome: "already_posted", ts: already.ts, postedText: already.text });
			const posted = post({
				channelId: input.channelId,
				threadTs: input.threadTs,
				userId: slack.me,
				userName: slack.myName,
				text: ctl.mangleSent ? ctl.mangleSent(input.text) : input.text,
				isBot: false,
			});
			return ran({ ok: true, outcome: "sent", ts: posted.ts, postedText: posted.text });
		},
	};
}
