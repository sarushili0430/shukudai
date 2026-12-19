import { describe, expect, it } from "vitest";
import { snoozeUntil } from "./snooze.ts";

describe("snoozeUntil", () => {
	const now = new Date(2026, 11, 18, 22, 30).getTime();
	it("3h adds three hours", () => {
		expect(snoozeUntil("3h", now) - now).toBe(3 * 60 * 60 * 1000);
	});
	it("tomorrow_morning is 9:00 local on the next day", () => {
		expect(new Date(snoozeUntil("tomorrow_morning", now))).toEqual(new Date(2026, 11, 19, 9, 0));
	});
});
