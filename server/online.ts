import { connect } from "node:net";

// Whether a TCP connection to host:port opens within timeoutMs. Never rejects.
export function canConnect(host: string, port: number, timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		// By default Node gives each address of the host only 500 ms, which reads a slow link as no link.
		const socket = connect({ host, port, autoSelectFamilyAttemptTimeout: timeoutMs / 2 });
		const settle = (connected: boolean) => {
			clearTimeout(timer);
			socket.destroy();
			resolve(connected);
		};
		// Not the socket's own timeout, which is for an idle socket and does not bound the DNS lookup.
		const timer = setTimeout(() => settle(false), timeoutMs);
		socket.on("connect", () => settle(true)).on("error", () => settle(false));
	});
}
