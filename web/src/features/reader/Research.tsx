import type { ResearchDoc } from "../../../../server/features/tickets/ticket.ts";
import type { Ticket } from "../../api.ts";
import { IconSpark } from "../../ui/icons.tsx";
import { ServiceMark } from "../../ui/ServiceMark.tsx";
import { SERVICES } from "../../ui/services.ts";
import { clock } from "../../ui/time.ts";

export function Research({ ticket: t, now }: { ticket: Ticket; now: number }) {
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
					<p className="research-findings">{r.findings}</p>
					{r.docs.length > 0 && <ol className="research-docs" aria-label="引用元">{r.docs.map(doc)}</ol>}
					{r.searched.length > 0 && (
						<p className="research-foot">
							{r.searched.map((s) => SERVICES[s].name).join("・")}を調べました（{clock(r.at, now)}）
						</p>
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
