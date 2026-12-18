const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function elapsed(from: number, now: number): string {
	const d = Math.max(0, now - from);
	if (d < HOUR) return `${Math.max(1, Math.floor(d / MIN))}分`;
	if (d < DAY) return `${Math.floor(d / HOUR)}時間`;
	return `${Math.floor(d / DAY)}日`;
}

// A day without a reply is overdue homework.
export const overdue = (from: number, now: number) => now - from >= DAY;

const two = (n: number) => String(n).padStart(2, "0");

export function clock(t: number, now: number): string {
	const d = new Date(t);
	const n = new Date(now);
	const hm = `${d.getHours()}:${two(d.getMinutes())}`;
	if (d.toDateString() === n.toDateString()) return hm;
	const y = new Date(now - DAY);
	if (d.toDateString() === y.toDateString()) return `昨日 ${hm}`;
	return `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}
