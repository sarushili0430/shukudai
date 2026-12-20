import { ageTone, clock, elapsed } from "../../ui/time.ts";
import { since, type Item } from "./inbox.ts";

// How long the item has waited. The pill warms while something is owed, so a ticket classed as needing no reply stays grey.
export function Age({ item, now, suffix = "" }: { item: Item; now: number; suffix?: string }) {
	const from = since(item);
	const tone = item.status === "not_needed" ? "fresh" : ageTone(from, now);
	return (
		<span className={`age ${tone}`} title={`${clock(from, now)}に${item.source === "slack" ? "受信" : "追加"}`}>
			{elapsed(from, now)}
			{suffix}
		</span>
	);
}
