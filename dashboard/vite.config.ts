import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Safe{Wallet} fetches manifest.json from this origin and then frames the page.
const cors = { origin: "https://app.safe.global", methods: ["GET"] };

export default defineConfig({
  plugins: [react()],
  // Relative asset paths, so the build also works from a sub-path.
  base: "./",
  // The deployment records are imported from ../deployments.
  server: { port: 5180, strictPort: true, cors, fs: { allow: [".", "../deployments"] } },
  preview: { port: 5180, strictPort: true, cors },
});
