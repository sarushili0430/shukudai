import dns from "node:dns";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { canConnect } from "./online.ts";

it("answers whether the port accepts a connection, and hangs up after", async () => {
	const server = createServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	const { port } = server.address() as AddressInfo;
	expect(await canConnect("127.0.0.1", port, 1000)).toBe(true);
	// Resolves only once the probe's connection is gone.
	await new Promise((closed) => server.close(closed));
	expect(await canConnect("127.0.0.1", port, 1000)).toBe(false);
});

it("gives up when the DNS lookup never answers", async () => {
	const lookup = vi.spyOn(dns, "lookup").mockImplementation((() => {}) as unknown as typeof dns.lookup);
	expect(await canConnect("host.example", 443, 20)).toBe(false);
	expect(lookup).toHaveBeenCalled();
	lookup.mockRestore();
});
