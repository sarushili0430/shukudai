import type { Ticket } from "../../api.ts";
import { ageTone, clock, elapsed } from "../../ui/time.ts";

// How long the ticket has waited. The pill warms while a reply is owed, so one classed as needing none stays grey.
export function Age({ ticket: t, now, suffix = "" }: { ticket: Ticket; now: number; suffix?: string }) {
	const tone = t.status === "not_needed" ? "fresh" : ageTone(t.receivedAt, now);
	return (
		<span className={`age ${tone}`} title={`${clock(t.receivedAt, now)}に受信`}>
			{elapsed(t.receivedAt, now)}
			{suffix}
		</span>
	);
}
