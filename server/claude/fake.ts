// In-memory Slack standing in for claude -p when SHUKUDAI_CLAUDE=fake, and in tests.
// Nothing here reaches the network.
import { compareTs, parseSlackTs, type ChannelId, type ChannelKind, type SlackMessage, type SlackTs, type UserId } from "../slack.ts";
import { NO_USAGE, type ClaudeRunner, type Run } from "./runner.ts";
import type { DraftOutput, ResearchResult, SearchHit } from "./schemas.ts";

type FakeChannel = { id: ChannelId; name: string; kind: ChannelKind };

export type FakeMessage = SlackMessage & {
	channelId: ChannelId;
	threadTs: SlackTs | null;
	mentionsMe?: boolean;
	// What the fake draft run answers for a ticket whose conversation this message is the latest hint in.
	draftHint?: Omit<DraftOutput, "ticketId" | "research"> & { research?: string };
	researchHint?: ResearchResult;
};

export type FakeSlack = { me: UserId; myName: string; channels: FakeChannel[]; messages: FakeMessage[] };

export type FakeControls = {
	failCollect: boolean;
	// Collect succeeds this many times, then fails. null means never.
	failCollectAfter: number | null;
	failThreads: boolean;
	failFollow: boolean;
	failChannels: boolean;
	// Searching these days for old @channel messages fails. Given as the start of the range.
	failBroadcasts: (afterSec: number) => boolean;
	failCheck: boolean;
	// "before" fails without posting. "after" posts, then reports failure, like a timeout after Slack accepted it.
	failPost: "before" | "after" | null;
	sendDelayMs: number;
	// Lets a test make Slack store something other than what was sent.
	mangleSent: ((text: string) => string) | null;
	// Lets a test make Slack place the post somewhere other than asked.
	misroutePost: { channelId?: ChannelId; threadTs?: SlackTs | null } | null;
};

type FakeRunner = ClaudeRunner & {
	slack: FakeSlack;
	controls: FakeControls;
	calls: { collect: number; channels: number; broadcasts: number; follow: number; threads: number; draft: number; research: number; check: number; post: number };
	// Puts a message into the fake Slack, as if someone wrote it now.
	append(message: Omit<FakeMessage, "ts">): FakeMessage;
};

const strip = ({ ts, userId, userName, text, isBot }: FakeMessage): SlackMessage => ({ ts, userId, userName, text, isBot });

const ran = <R>(result: R): Run<R> => ({ result, costUsd: 0, durationMs: 0, usage: NO_USAGE });

export function createFakeRunner(slack: FakeSlack, controls: Partial<FakeControls> = {}, now = Date.now): FakeRunner {
	const ctl: FakeControls = {
		failCollect: false,
		failCollectAfter: null,
		failThreads: false,
		failFollow: false,
		failChannels: false,
		failBroadcasts: () => false,
		failCheck: false,
		failPost: null,
		sendDelayMs: 0,
		mangleSent: null,
		misroutePost: null,
		...controls,
	};
	const calls = { collect: 0, channels: 0, broadcasts: 0, follow: 0, threads: 0, draft: 0, research: 0, check: 0, post: 0 };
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

	const append: FakeRunner["append"] = (message) => {
		const ts = parseSlackTs(`${Math.floor(now() / 1000)}.${String(++seq).padStart(6, "0")}`);
		const full = { ...message, ts };
		slack.messages.push(full);
		return full;
	};

	const inWindow = (input: { afterSec: number; beforeSec: number }) =>
		slack.messages.filter((m) => {
			const sec = Number(m.ts.split(".")[0]);
			return sec >= input.afterSec && sec <= input.beforeSec;
		});

	const toHit = (m: FakeMessage): SearchHit => {
		const ch = channel(m.channelId);
		return {
			channelId: m.channelId,
			channelName: ch.name,
			channelKind: ch.kind,
			ts: m.ts,
			threadTs: m.threadTs,
			permalink: `https://fake.slack.com/archives/${m.channelId}/p${m.ts.replace(".", "")}`,
			userId: m.userId,
			userName: m.userName,
			text: m.text,
			isBot: m.isBot,
		};
	};

	// Like the real searches, <!channel> also matches the bare word.
	const findBroadcasts = (input: { afterSec: number; beforeSec: number }) =>
		inWindow(input)
			.filter((m) => channel(m.channelId).kind === "channel" && /channel|here/.test(m.text))
			.map(toHit);

	return {
		slack,
		controls: ctl,
		calls,
		append,

		async collect(input) {
			calls.collect++;
			const exhausted = ctl.failCollectAfter !== null && calls.collect > ctl.failCollectAfter;
			if (ctl.failCollect || exhausted) return ran({ ok: false, error: "Slack connector unreachable (fake)" });
			const found = inWindow(input);
			// Like the real searches: mentions of me anywhere, plus every message in my DMs and group DMs.
			const hits = found.filter((m) => channel(m.channelId).kind !== "channel" || m.mentionsMe === true).map(toHit);
			const myMessages = found
				.filter((m) => m.userId === slack.me)
				.map(({ channelId, ts, threadTs, text }) => ({ channelId, ts, threadTs, text }));
			return ran({ ok: true, myUserId: slack.me, hits, myMessages });
		},

		async collectChannels(input) {
			calls.channels++;
			if (ctl.failChannels) return ran({ ok: false, error: "Slack channel search failed (fake)" });
			const found = inWindow(input).filter((m) => channel(m.channelId).kind === "channel");
			// Like the real search, with:<@me> finds only threads I posted in.
			const threadMessages = found
				.filter((m) => m.userId !== slack.me)
				.filter((m) => {
					const thread = conversation(m.channelId, m.threadTs ?? m.ts);
					return thread.length > 1 && thread.some((x) => x.userId === slack.me);
				})
				.map(toHit);
			return ran({ ok: true, myUserId: slack.me, broadcasts: findBroadcasts(input), threadMessages });
		},

		async broadcasts(input) {
			calls.broadcasts++;
			if (ctl.failBroadcasts(input.afterSec)) return ran({ ok: false, error: "Slack broadcast search failed (fake)" });
			return ran({ ok: true, broadcasts: findBroadcasts(input) });
		},

		async threads(input) {
			calls[input.newOnly ? "follow" : "threads"]++;
			if (input.newOnly ? ctl.failFollow : ctl.failThreads) return ran({ ok: false, error: "Slack read failed (fake)" });
			const conversations = input.conversations.map((c) => ({
				channelId: c.channelId,
				threadTs: c.threadTs,
				messages: conversation(c.channelId, c.threadTs)
					.filter((m) => (c.threadTs !== null && !input.newOnly) || compareTs(m.ts, c.oldest) > 0)
					.map(strip),
			}));
			return ran({ ok: true, conversations });
		},

		async draft(input) {
			calls.draft++;
			const drafts = input.tickets.map((t) => {
				// The latest hint wins, as the real run judges the conversation as it stands now.
				const seen = new Set(t.context.filter((m) => compareTs(m.ts, t.triggerTs) >= 0).map((m) => m.ts));
				const hint = slack.messages.filter((m) => m.draftHint && seen.has(m.ts)).sort((a, b) => compareTs(b.ts, a.ts))[0]?.draftHint;
				return {
					ticketId: t.ticketId,
					kind: hint?.kind ?? ("reply" as const),
					summary: hint?.summary ?? `${t.authorName}さんからの連絡`,
					draft: hint?.draft ?? "確認します。少々お待ちください。",
					research: hint?.research ?? null,
				};
			});
			return { ...ran({ ok: true as const, drafts }), by: { model: "fake", promptHash: "fake" } };
		},

		async research(input) {
			calls.research++;
			const hint = slack.messages.find((m) => m.ts === input.triggerTs)?.researchHint;
			const fallback = { findings: `「${input.question}」について調べました。`, docs: [] };
			return ran(hint ?? { ok: true, searched: ["slack"], ...fallback });
		},

		async check(input) {
			calls.check++;
			if (ctl.failCheck) return ran({ ok: false, error: "Slack read failed (fake)" });
			const myMessages = conversation(input.channelId, input.threadTs)
				.filter((m) => m.userId === input.myUserId && compareTs(m.ts, input.triggerTs) > 0)
				.map(({ ts, userId, text }) => ({ ts, userId, text }));
			return ran({ ok: true, myMessages });
		},

		async post(input) {
			calls.post++;
			if (ctl.sendDelayMs > 0) await new Promise((r) => setTimeout(r, ctl.sendDelayMs));
			if (ctl.failPost === "before") return ran({ ok: false, error: "Slack send failed (fake)" });
			const posted = append({
				channelId: input.channelId,
				threadTs: input.threadTs,
				...ctl.misroutePost,
				userId: slack.me,
				userName: slack.myName,
				text: ctl.mangleSent ? ctl.mangleSent(input.text) : input.text,
				isBot: false,
			});
			if (ctl.failPost === "after") return ran({ ok: false, error: "timed out after Slack accepted the post (fake)" });
			return ran({ ok: true, channelId: posted.channelId, threadTs: posted.threadTs, ts: posted.ts, postedText: posted.text });
		},
	};
}
