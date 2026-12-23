import { Fragment, type ReactNode } from "react";
import { MENTION_ME, richBlocks, shortUrl, type Block, type Inline } from "./richText.ts";
import { ServiceMark } from "./ServiceMark.tsx";
import { serviceFor } from "./services.ts";

export function RichText({ text, me, className }: { text: string; me: string | null; className: string }) {
	return <div className={`rich ${className}`}>{richBlocks(text, me).map(block)}</div>;
}

function block(b: Block, key: number): ReactNode {
	switch (b.type) {
		case "para":
			return <p key={key}>{b.lines.flatMap((line, i) => (i === 0 ? [inlines(line)] : ["\n", inlines(line)]))}</p>;
		case "quote":
			return <blockquote key={key}>{b.blocks.map(block)}</blockquote>;
		case "list":
			return (
				<ul key={key}>
					{b.items.map((item, i) => (
						<li key={i} style={item.depth ? { marginInlineStart: `${item.depth * 1.3}em` } : undefined}>
							<span className="rich-marker" aria-hidden="true">
								{item.marker}
							</span>
							<span>{inlines(item.content)}</span>
						</li>
					))}
				</ul>
			);
		case "code":
			return (
				<pre key={key}>
					<code>{b.text}</code>
				</pre>
			);
	}
}

function inlines(nodes: Inline[]): ReactNode[] {
	return nodes.map((n, key) => {
		switch (n.type) {
			case "text":
				return <MentionText key={key} text={n.text} />;
			case "code":
				return <code key={key}>{n.text}</code>;
			case "emoji":
				return (
					<span key={key} className="emoji-name">
						:{n.name}:
					</span>
				);
			case "strong":
				return <strong key={key}>{inlines(n.children)}</strong>;
			case "em":
				return <em key={key}>{inlines(n.children)}</em>;
			case "strike":
				return <s key={key}>{inlines(n.children)}</s>;
			case "link": {
				const service = serviceFor(n.url);
				return (
					<a key={key} className="rich-link" href={n.url} target="_blank" rel="noreferrer" title={n.url}>
						{service && <ServiceMark service={service} />}
						{n.label ?? shortUrl(n.url)}
					</a>
				);
			}
		}
	});
}

function MentionText({ text }: { text: string }) {
	const [first, ...rest] = text.split(MENTION_ME);
	return (
		<>
			{first}
			{rest.map((part, i) => (
				<Fragment key={i}>
					<span className="mention">{MENTION_ME}</span>
					{part}
				</Fragment>
			))}
		</>
	);
}
