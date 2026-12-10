import { defineConfig } from "vite";
import { timetablesPlugin } from "./server/timetables";

// Relative base so the build works from any path, such as GitHub Pages.
export default defineConfig({
  base: "./",
  // Downloads and trims UK timetables for the app (see server/timetables.ts).
  plugins: [timetablesPlugin()],
  // Allow Tailscale hostnames (*.ts.net) so `npm run phone` works through
  // `tailscale serve`, which forwards the phone's Host header.
  server: { allowedHosts: [".ts.net"] },
  preview: { allowedHosts: [".ts.net"], port: 4173, strictPort: true },
});
