import type { ResearchDoc } from "../../../../server/features/tickets/ticket.ts";
import type { Ticket } from "../../api.ts";
import { IconDown, IconSpark } from "../../ui/icons.tsx";
import { RichText } from "../../ui/RichText.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";

export function Research({ ticket: t }: { ticket: Ticket }) {
	const r = t.research;
	if (r === null) return null;
	return (
		<section className="research" aria-label="AIの下調べ">
			<p className="research-head">
				<IconSpark />
				AIの下調べ
			</p>
			{r.status === "pending" && (
				<p className="research-wait">
					{t.status !== "open" && t.status !== "snoozed"
						? "閉じたチケットなので、下調べしていません。"
						: r.attempts > 0
							? "下調べに失敗しました。同期のときにもう一度調べます。"
							: "同期のときに下調べします。"}
				</p>
			)}
			{r.status === "failed" && <p className="error">下調べできませんでした: {r.error}</p>}
			{r.status === "done" && (
				<>
					<RichText className="research-findings" text={r.findings} me={null} />
					{r.docs.length > 0 && (
						<details className="research-docs">
							<summary>
								引用元 {r.docs.length}件
								<IconDown />
							</summary>
							<ol>{r.docs.map(doc)}</ol>
						</details>
					)}
				</>
			)}
		</section>
	);
}

function doc(d: ResearchDoc, index: number) {
	return (
		<li key={index}>
			<span className="research-doc-title">
				{d.source ? <ServiceMark service={d.source} /> : <span className="service" aria-hidden="true" />}
				{d.url ? (
					<a href={d.url} target="_blank" rel="noreferrer">
						{d.title}
					</a>
				) : (
					d.title
				)}
			</span>
		</li>
	);
}
