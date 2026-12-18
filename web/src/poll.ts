export type Poller = { now: () => void; stop: () => void };

// Runs fn, then again delay() after each run ends, so two requests never overlap. now() runs it at once,
// or right after the run in flight, whose answer may predate whatever asked for a fresh one.
export function poll(fn: () => Promise<void>, delay: () => number): Poller {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let running = false;
	let again = false;
	let stopped = false;
	const tick = () => {
		clearTimeout(timer);
		if (running) {
			again = true;
			return;
		}
		running = true;
		void fn().finally(() => {
			running = false;
			if (stopped) return;
			if (again) {
				again = false;
				tick();
			} else {
				timer = setTimeout(tick, delay());
			}
		});
	};
	tick();
	return {
		now: tick,
		stop: () => {
			stopped = true;
			clearTimeout(timer);
		},
	};
}
