export const MENTION_ME = "@自分";

// Keep the actual destination separate from the display text. Link labels can be URLs too.
type Part = { text: string; url?: string };

const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// First consume Slack's <URL|label> or <URL>, then bare URLs. Decode entities only after parsing.
const LINKS = /<(https?:\/\/[^\s<>|]+)(?:\|([^>]*))?>|https?:\/\/[^\s<>"|、。「」【】（）]+/gi;

export function slackParts(rawText: string, me: string | null): Part[] {
	const text = formatTokens(rawText, me);
	const parts: Part[] = [];
	let from = 0;
	for (const match of text.matchAll(LINKS)) {
		const [full, target, label] = match;
		const raw = target ?? full.replace(/[.,!?;:)\]]+$/, "");
		const url = decode(raw);
		const before = decode(text.slice(from, match.index));
		if (before || label) parts.push({ text: label ? `${before}${decode(label)} ` : before });
		parts.push({ text: label ? `(${url})` : url, url });
		from = match.index + (target ? full.length : raw.length);
	}
	if (from < text.length) parts.push({ text: decode(text.slice(from)) });
	return parts;
}

export function slackText(text: string, me: string | null) {
	return slackParts(text, me).map((part) => part.text).join("");
}

function formatTokens(text: string, me: string | null): string {
	return text
		.replace(/<@([A-Z0-9]+)(?:\|([^>]+))?>/g, (_, id: string, name?: string) => (id === me ? MENTION_ME : `@${name ?? id}`))
		.replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, "@$1")
		.replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_, label?: string) => label || "@グループ")
		.replace(/<!date\^[^|>]*\|([^>]*)>/g, "$1")
		.replace(/<#[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `#${name || "チャンネル"}`)
		.replace(/<mailto:([^|>]+)(?:\|([^>]+))?>/g, (_, addr: string, label?: string) =>
			label && label !== addr ? `${label} (${addr})` : addr,
		);
}
