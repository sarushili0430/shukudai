import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	root: import.meta.dirname,
	plugins: [react()],
	build: { outDir: "dist", emptyOutDir: true },
	server: {
		host: "127.0.0.1",
		// The API checks the Host header, so present the server's own host.
		proxy: { "/api": { target: "http://127.0.0.1:4870", changeOrigin: true } },
	},
});
