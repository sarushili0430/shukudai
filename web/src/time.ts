const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function elapsed(from: number, now: number): string {
	const d = Math.max(0, now - from);
	if (d < HOUR) return `${Math.max(1, Math.floor(d / MIN))}分`;
	if (d < DAY) return `${Math.floor(d / HOUR)}時間`;
	return `${Math.floor(d / DAY)}日`;
}

// How long a message has waited, as the step its age pill has warmed to. A day without a reply is overdue homework.
export type AgeTone = "fresh" | "warm" | "hot" | "overdue";

export function ageTone(from: number, now: number): AgeTone {
	const d = now - from;
	if (d >= DAY) return "overdue";
	if (d >= 8 * HOUR) return "hot";
	if (d >= 3 * HOUR) return "warm";
	return "fresh";
}

const two = (n: number) => String(n).padStart(2, "0");

export function clock(t: number, now: number): string {
	const d = new Date(t);
	const n = new Date(now);
	const hm = `${d.getHours()}:${two(d.getMinutes())}`;
	const day = (offset: number) => new Date(n.getFullYear(), n.getMonth(), n.getDate() + offset).toDateString();
	if (d.toDateString() === day(0)) return hm;
	if (d.toDateString() === day(-1)) return `昨日 ${hm}`;
	if (d.toDateString() === day(1)) return `明日 ${hm}`;
	const md = `${d.getMonth() + 1}/${d.getDate()}`;
	return d.getFullYear() === n.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}/${md} ${hm}`;
}
