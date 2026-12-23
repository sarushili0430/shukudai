import shortcodes from "emojibase-data/en/shortcodes/iamcal.json" with { type: "json" };

export const MENTION_ME = "@自分";

// A link keeps its actual destination apart from what it shows. A label that is itself a URL is dropped,
// so the reader sees where the link really goes.
export type Inline =
	| { type: "text"; text: string }
	| { type: "link"; url: string; label: string | null }
	| { type: "code"; text: string }
	| { type: "strong" | "em" | "strike"; children: Inline[] };

type ListItem = { depth: number; marker: string; content: Inline[] };

export type Block =
	| { type: "para"; lines: Inline[][] }
	| { type: "quote"; blocks: Block[] }
	| { type: "list"; items: ListItem[] }
	| { type: "code"; text: string };

// Slack mrkdwn (*bold*, _italic_, ~strike~, > quote, • list, <url|label>) and the Markdown that research
// writes (**bold**, - list, [label](url)) read the same way, so one parser serves both.
export function richBlocks(raw: string, me: string | null): Block[] {
	const lines = unquoteWhole(formatTokens(raw, me).split("\n"));
	const read = blocks(lines);
	if (read.length > 0) return read;
	// Nothing but a workspace's own emoji: their names say more than an empty message.
	const names = lines.join(" ").trim();
	return names ? [{ type: "para", lines: [[{ type: "text", text: names }]] }] : [];
}

export function plainText(raw: string, me: string | null): string {
	return richBlocks(raw, me).map(blockText).join("\n");
}

export function linkUrls(raw: string): string[] {
	const urls: string[] = [];
	const visit = (nodes: Inline[]) => {
		for (const n of nodes) {
			if (n.type === "link") urls.push(n.url);
			else if ("children" in n) visit(n.children);
		}
	};
	const walk = (bs: Block[]) => {
		for (const b of bs) {
			if (b.type === "para") b.lines.forEach(visit);
			else if (b.type === "quote") walk(b.blocks);
			else if (b.type === "list") b.items.forEach((item) => visit(item.content));
		}
	};
	walk(richBlocks(raw, null));
	return urls;
}

const SHORT_URL_MAX = 40;

// host/first/segments/… within about 40 characters; the full URL stays in the link and its tooltip.
export function shortUrl(url: string): string {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return url;
	}
	const host = u.hostname.replace(/^www\./, "");
	const segments = u.pathname
		.split("/")
		.filter(Boolean)
		.map((s) => {
			const readable = safeDecode(s);
			// Notion page slugs end in a 32-digit id after the title.
			return readable.replace(/-[0-9a-f]{32}$/i, "") || readable;
		});
	let out = host;
	let shown = 0;
	for (const seg of segments) {
		if (shown > 0 && out.length + 1 + seg.length > SHORT_URL_MAX) break;
		out += `/${seg}`;
		shown++;
	}
	if (out.length > SHORT_URL_MAX) return `${out.slice(0, SHORT_URL_MAX - 1)}…`;
	if (shown < segments.length) return `${out}/…`;
	return u.search || u.hash ? `${out}…` : out;
}

const safeDecode = (s: string) => {
	try {
		return decodeURIComponent(s);
	} catch {
		return s;
	}
};

const decode = (text: string) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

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

// ---- blocks

const QUOTE = /^(?:>|&gt;) ?/;
const FENCE = "```";
const ITEM = /^([ \t]*)([•◦▪\-*+]|\d{1,3}[.)]|[a-zA-Z][.)])[ \t]+(\S.*)$/;
const HEADING = /^#{1,6}[ \t]+(\S.*)$/;
const BULLETS: Record<string, string> = { "-": "•", "*": "•", "+": "•" };

// The Slack connector shows each message as a quote, and collection sometimes copies that "> " into the
// text. A message that is a quote from its first line to its last is that copy, not a quote.
function unquoteWhole(lines: string[]): string[] {
	const filled = lines.filter((l) => l.trim());
	if (filled.length === 0 || !filled.every((l) => QUOTE.test(l))) return lines;
	return lines.map((l) => l.replace(QUOTE, ""));
}

function blocks(lines: string[]): Block[] {
	const out: Block[] = [];
	let para: Inline[][] = [];
	const flush = () => {
		if (para.length) out.push({ type: "para", lines: para });
		para = [];
	};
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;
		const start = line.trimStart();
		if (!start) {
			flush();
		} else if (start.startsWith(FENCE) && !start.slice(FENCE.length).includes(FENCE)) {
			flush();
			const body = [start.slice(FENCE.length)];
			for (i++; i < lines.length; i++) {
				const end = lines[i]!.indexOf(FENCE);
				if (end < 0) {
					body.push(lines[i]!);
					continue;
				}
				body.push(lines[i]!.slice(0, end));
				break;
			}
			out.push({ type: "code", text: decode(body.join("\n").replace(/^\n+|\n+$/g, "")) });
		} else if (QUOTE.test(line)) {
			flush();
			const quoted: string[] = [];
			for (; i < lines.length && QUOTE.test(lines[i]!); i++) quoted.push(lines[i]!.replace(QUOTE, ""));
			i--;
			const inner = blocks(quoted);
			if (inner.length) out.push({ type: "quote", blocks: inner });
		} else if (listItem(line)) {
			flush();
			const items: ListItem[] = [];
			for (let item; i < lines.length && (item = listItem(lines[i]!)); i++) {
				if (item.content.length) items.push(item);
			}
			i--;
			if (items.length) out.push({ type: "list", items });
		} else {
			const heading = HEADING.exec(start);
			const content = inline(heading ? heading[1]! : line);
			if (content.length === 0) continue;
			if (heading) {
				flush();
				out.push({ type: "para", lines: [[{ type: "strong", children: content }]] });
			} else {
				para.push(content);
			}
		}
	}
	flush();
	return out;
}

function listItem(line: string): ListItem | null {
	const m = ITEM.exec(line);
	if (!m) return null;
	const [, indent, marker, rest] = m as unknown as [string, string, string, string];
	const width = indent.replace(/\t/g, "    ").length;
	// "a." starts an item only inside a list, never a sentence such as "A. Smith".
	if (/^[a-zA-Z]/.test(marker) && width === 0) return null;
	const depth = Math.min(3, Math.max(Math.ceil(width / 4), marker === "◦" ? 1 : marker === "▪" ? 2 : 0));
	return { depth, marker: BULLETS[marker] ?? marker, content: inline(rest) };
}

// ---- inline

// Code and links are cut out first, so an "_" or "*" inside a URL never starts emphasis.
const ATOM =
	/```([^\n]+?)```|`([^`\n]+)`|<(https?:\/\/[^\s<>|]+)(?:\|([^>]*))?>|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<>"|、。「」【】（）]+/gi;
const URLISH = /^(?:https?:\/\/)?[\w-]+(?:\.[\w-]+)+(?:[/?#]|$)/i;
const SLOT = /\uE000(\d+)\uE001/;

const EMPHASIS = new RegExp(
	[
		String.raw`\*\*([^\s*](?:[^\n]*?[^\s*])?)\*\*`,
		String.raw`(?<![A-Za-z0-9*])\*([^\s*](?:[^\n*]*?[^\s*])?)\*(?![A-Za-z0-9*])`,
		String.raw`(?<![A-Za-z0-9_])_([^\s_](?:[^\n_]*?[^\s_])?)_(?![A-Za-z0-9_])`,
		String.raw`(?<![A-Za-z0-9~])~([^\s~](?:[^\n~]*?[^\s~])?)~(?![A-Za-z0-9~])`,
	].join("|"),
	"g",
);

function inline(raw: string): Inline[] {
	const atoms: Inline[] = [];
	let slotted = "";
	let from = 0;
	ATOM.lastIndex = 0;
	for (let m = ATOM.exec(raw); m; m = ATOM.exec(raw)) {
		const [full, fenced, code, target, label, mdLabel, mdUrl] = m;
		let end = m.index + full.length;
		let atom: Inline;
		if (fenced !== undefined || code !== undefined) atom = { type: "code", text: decode(fenced ?? code!) };
		else if (target) atom = link(target, label);
		else if (mdUrl) atom = link(mdUrl, mdLabel);
		else {
			const url = full.replace(/[.,!?;:)\]*_]+$/, "");
			end = m.index + url.length;
			atom = link(url, undefined);
		}
		slotted += `${raw.slice(from, m.index)}\uE000${atoms.length}\uE001`;
		atoms.push(atom);
		from = ATOM.lastIndex = end;
	}
	return emphasis(readEmoji(slotted + raw.slice(from)), atoms);
}

function link(url: string, rawLabel: string | undefined): Inline {
	const label = rawLabel ? decode(rawLabel).trim() : "";
	return { type: "link", url: decode(url), label: label && !URLISH.test(label) ? label : null };
}

function emphasis(marked: string, atoms: Inline[]): Inline[] {
	const text = marked.replace(DROPPED_AT_EDGE, "");
	const out: Inline[] = [];
	let from = 0;
	for (const m of text.matchAll(EMPHASIS)) {
		pushText(out, text.slice(from, m.index), atoms);
		const [, double, single, em, strike] = m;
		const type = strike !== undefined ? "strike" : em !== undefined ? "em" : "strong";
		const children = emphasis(double ?? single ?? em ?? strike!, atoms);
		if (children.length) out.push({ type, children });
		from = m.index + m[0].length;
	}
	pushText(out, text.slice(from), atoms);
	return out;
}

function pushText(out: Inline[], text: string, atoms: Inline[]) {
	text.split(SLOT).forEach((piece, i) => {
		if (i % 2) out.push(atoms[Number(piece)]!);
		else pushPlain(out, decode(piece.replace(DROPPED_RUN, (run) => (/\s/.test(run) ? " " : ""))));
	});
}

// ---- emoji

// Slack names emoji the way iamcal's emoji-data does. "12:30:45" is a time, so the colon must not follow a
// letter or digit, and a name that is not a standard emoji needs a letter.
const SHORTCODE = /(?<![A-Za-z0-9]):([a-z0-9_+'-]+):(?::skin-tone-([2-6]):)?/g;
const EMOJI = new Map<string, string>();
for (const [hex, names] of Object.entries(shortcodes as Record<string, string | string[]>)) {
	for (const name of [names].flat()) EMOJI.set(name, hex);
}

function emojiChar(hex: string, tone: string | undefined): string {
	const points = hex.split("-").map((h) => parseInt(h, 16));
	const char = String.fromCodePoint(...points);
	if (tone) return char + String.fromCodePoint(0x1f3fb + Number(tone) - 2);
	// Symbols such as ❤ (U+2764) show as text without the emoji variation selector.
	return points.length === 1 && points[0]! < 0x1f000 ? `${char}\uFE0F` : char;
}

// A workspace's own emoji has no picture here, so it is left out. DROPPED marks its place until emphasis is
// read, because "*:alert: 重要*" without the emoji would no longer be bold.
const DROPPED = "\uE002";
const DROPPED_AT_EDGE = /^\s*\uE002[\s\uE002]*|\s*\uE002[\s\uE002]*$/g;
const DROPPED_RUN = /\s*\uE002[\s\uE002]*/g;

function readEmoji(text: string): string {
	return text.replace(SHORTCODE, (full, name: string, tone?: string) => {
		const hex = EMOJI.get(name);
		if (hex) return emojiChar(hex, tone);
		return /[a-z]/.test(name) ? DROPPED : full;
	});
}

function pushPlain(out: Inline[], text: string) {
	if (!text) return;
	const last = out.at(-1);
	if (last?.type === "text") last.text += text;
	else out.push({ type: "text", text });
}

// ---- plain text, for one-line titles

function blockText(b: Block): string {
	if (b.type === "para") return b.lines.map(inlineText).join("\n");
	if (b.type === "quote") return b.blocks.map(blockText).join("\n");
	if (b.type === "list") return b.items.map((item) => `${item.marker} ${inlineText(item.content)}`).join("\n");
	return b.text;
}

function inlineText(nodes: Inline[]): string {
	return nodes
		.map((n) => {
			if (n.type === "text" || n.type === "code") return n.text;
			if (n.type === "link") return n.label ?? shortUrl(n.url);
			return inlineText(n.children);
		})
		.join("");
}
