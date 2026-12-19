// The times a snooze can run to. Tickets and todos snooze the same way.
export const SNOOZE_PRESETS = ["3h", "tomorrow_morning"] as const;
export type SnoozePreset = (typeof SNOOZE_PRESETS)[number];

export function snoozeUntil(preset: SnoozePreset, now: number): number {
	if (preset === "3h") return now + 3 * 60 * 60 * 1000;
	const d = new Date(now);
	d.setDate(d.getDate() + 1);
	d.setHours(9, 0, 0, 0);
	return d.getTime();
}
