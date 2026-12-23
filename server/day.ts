// Routines come back Monday to Friday, by this machine's clock. Public holidays are not known here.
export const isWorkday = (now: number) => ![0, 6].includes(new Date(now).getDay());

// The local calendar day, as YYYY-MM-DD.
export function dayOf(now: number): string {
	const d = new Date(now);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
