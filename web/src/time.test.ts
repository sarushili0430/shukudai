import { describe, expect, it } from "vitest";
import { ageTone, clock, elapsed } from "./time.ts";

// Local wall-clock times, so the expectations hold in any TZ.
const at = (y: number, mo: number, d: number, h: number, mi: number) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 12, 18, 10, 30);

describe("clock", () => {
	it("shows only the time for today", () => {
		expect(clock(at(2026, 12, 18, 9, 5), NOW)).toBe("9:05");
	});

	it("labels yesterday and tomorrow", () => {
		expect(clock(at(2026, 12, 17, 23, 59), NOW)).toBe("昨日 23:59");
		expect(clock(at(2026, 12, 19, 9, 0), NOW)).toBe("明日 9:00");
	});

	it("shows month and day for other days this year", () => {
		expect(clock(at(2026, 12, 16, 8, 0), NOW)).toBe("12/16 8:00");
		expect(clock(at(2026, 12, 20, 8, 0), NOW)).toBe("12/20 8:00");
	});

	it("adds the year for another year", () => {
		expect(clock(at(2025, 12, 18, 10, 30), NOW)).toBe("2025/12/18 10:30");
		expect(clock(at(2027, 1, 5, 7, 0), NOW)).toBe("2027/1/5 7:00");
	});

	it("names the neighbouring day across a year boundary", () => {
		expect(clock(at(2027, 1, 1, 9, 0), at(2026, 12, 31, 23, 0))).toBe("明日 9:00");
		expect(clock(at(2026, 12, 31, 22, 0), at(2027, 1, 1, 1, 0))).toBe("昨日 22:00");
	});
});

describe("elapsed and ageTone", () => {
	it("counts minutes, hours, then days", () => {
		expect(elapsed(NOW - 30_000, NOW)).toBe("1分");
		expect(elapsed(NOW - 59 * 60_000, NOW)).toBe("59分");
		expect(elapsed(NOW - 5 * 3600_000, NOW)).toBe("5時間");
		expect(elapsed(NOW - 49 * 3600_000, NOW)).toBe("2日");
	});

	it("warms at 3 hours, again at 8, and marks a day without a reply as overdue", () => {
		const waited = (ms: number) => ageTone(NOW - ms, NOW);
		expect(waited(0)).toBe("fresh");
		expect(waited(3 * 3600_000 - 1)).toBe("fresh");
		expect(waited(3 * 3600_000)).toBe("warm");
		expect(waited(8 * 3600_000 - 1)).toBe("warm");
		expect(waited(8 * 3600_000)).toBe("hot");
		expect(waited(24 * 3600_000 - 1)).toBe("hot");
		expect(waited(24 * 3600_000)).toBe("overdue");
		expect(waited(5 * 24 * 3600_000)).toBe("overdue");
	});
});
