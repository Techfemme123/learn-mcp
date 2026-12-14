import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// Build the Worker with Cloudflare's Vite plugin, which reads this step's cloudflare.config.ts.
export default defineConfig({
  plugins: [cloudflare()],
});
