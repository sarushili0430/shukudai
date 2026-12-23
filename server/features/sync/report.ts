// A sync run as counts, times, costs and tokens. Never message text.
import type { Db } from "../../db.ts";
import { CHANNEL_KINDS, type ChannelKind } from "../../slack.ts";
import { catchUpProgress } from "./catch-up.ts";
import { getRaw, type SyncRun } from "./runs.ts";
import type { SyncTrace } from "./sync.ts";
import { FATES, type Breakdown } from "./unreplied.ts";

const usd = (v: number | null) => (v === null ? "-" : `$${v.toFixed(4)}`);
const sec = (ms: number | null) => (ms === null ? "-" : `${(ms / 1000).toFixed(1)}s`);
const iso = (unixSec: number | null) => (unixSec === null ? "-" : new Date(unixSec * 1000).toISOString());
const k = (tokens: number) => `${(tokens / 1000).toFixed(1)}k`;

function fateTable(b: Breakdown): string[] {
	const header = ["fate", ...CHANNEL_KINDS, "total"];
	const rows: (string | number)[][] = FATES.map((fate) => [fate, ...CHANNEL_KINDS.map((kind) => b.byKind[kind][fate]), b.byFate[fate]]);
	const kindTotal = (kind: ChannelKind) => FATES.reduce((sum, f) => sum + b.byKind[kind][f], 0);
	rows.push(["total", ...CHANNEL_KINDS.map(kindTotal), b.total]);
	const width = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
	const line = (cells: (string | number)[]) =>
		cells.map((c, i) => (i === 0 ? String(c).padEnd(width[i]!) : String(c).padStart(width[i]!))).join("  ");
	return [line(header), ...rows.map(line)];
}

export function runReport(db: Db, run: SyncRun): string {
	const wall = run.finishedAt === null ? null : run.finishedAt - run.startedAt;
	const lines = [
		`run ${run.id}: ${run.status}${run.error ? ` (${run.error})` : ""}`,
		`window: ${iso(run.searchedAfter)} .. ${iso(run.searchedUntil)}`,
		`wall ${sec(wall)}; collect ${sec(run.collectDurationMs)} ${usd(run.collectCostUsd)}; draft ${sec(run.draftDurationMs)} ${usd(run.draftCostUsd)}; research ${sec(run.researchDurationMs)} ${usd(run.researchCostUsd)}`,
	];
	const trace = getRaw(db, run.id) as SyncTrace | null;
	for (const r of trace?.runs ?? []) {
		const u = r.usage;
		lines.push(
			`  ${r.name.padEnd(16)} ${sec(r.durationMs).padStart(6)} ${usd(r.costUsd)}  turns ${u.turns}, cache write ${k(u.cacheWrite)}, cache read ${k(u.cacheRead)}, output ${k(u.output)}`,
		);
	}
	if (trace?.follow && !trace.follow.ok) lines.push(`  could not read what is new in live threads: ${trace.follow.error}`);
	if (trace?.catchUp) {
		const { day, error } = trace.catchUp;
		const { days, done, givenUp } = catchUpProgress(db);
		lines.push(
			`  @channel catch-up ${iso(day.afterSec)} .. ${iso(day.beforeSec)}: ${error ?? "done"}; ${done} of ${days} days done${givenUp > 0 ? `, ${givenUp} given up` : ""}`,
		);
	}
	lines.push(
		`messages ${run.itemsFound ?? "-"}, tickets created ${run.ticketsCreated ?? "-"}, auto_done ${run.autoDone ?? "-"}, drafted ${run.drafted ?? "-"}, researched ${run.researched ?? "-"}`,
	);
	if (run.breakdown) lines.push("", ...fateTable(run.breakdown));
	return lines.join("\n");
}
