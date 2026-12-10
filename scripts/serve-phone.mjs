// Build the app and serve it over HTTPS to your other Tailscale devices
// (such as your phone). Phones only allow geolocation on HTTPS pages, which
// `tailscale serve` provides with a real certificate for your *.ts.net name.
//
//   npm run phone          build, serve, and print the URL
//   npm run phone -- --dev serve the Vite dev server instead (live reload)
//
// Press Ctrl+C to stop. That also removes the Tailscale serve config.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const PORT = 4173;
const HTTPS_PORT = Number(process.env.PHONE_HTTPS_PORT || 8443);
const dev = process.argv.includes("--dev");

function findTailscale() {
  const candidates = [
    "tailscale",
    "C:\\Program Files\\Tailscale\\tailscale.exe",
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  ];
  for (const c of candidates) {
    if (c !== "tailscale" && !existsSync(c)) continue;
    const r = spawnSync(c, ["version"], { encoding: "utf8" });
    if (r.status === 0) return c;
  }
  console.error("Could not find the tailscale command. Install Tailscale and sign in first.");
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: process.platform === "win32", ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

const tailscale = findTailscale();
const status = spawnSync(tailscale, ["status", "--json"], { encoding: "utf8" });
if (status.status !== 0) {
  console.error("Tailscale is not running or not signed in:\n" + status.stderr);
  process.exit(1);
}
const host = JSON.parse(status.stdout).Self?.DNSName?.replace(/\.$/, "");
if (!host) {
  console.error("This device has no Tailscale DNS name. Turn on MagicDNS in the Tailscale admin console.");
  process.exit(1);
}

if (!dev) run("npm", ["run", "build"]);

// https://<host>:HTTPS_PORT/ -> http://127.0.0.1:PORT, in the background.
// The first time, Tailscale may print a link to turn on HTTPS for your tailnet.
run(tailscale, ["serve", "--bg", "--yes", `--https=${HTTPS_PORT}`, `http://127.0.0.1:${PORT}`], { shell: false });

// Run Vite's own script with this Node directly (no shell or npx), so that
// stopping it stops Vite itself on every OS, including Windows.
// (vite/bin isn't in Vite's package exports, so go via its package.json.)
const require = createRequire(import.meta.url);
const vitePkg = require.resolve("vite/package.json");
const viteBin = join(dirname(vitePkg), require(vitePkg).bin.vite);
// Bind to 127.0.0.1 explicitly: tailscale serve proxies to 127.0.0.1, but
// Vite's default "localhost" can resolve to ::1 only (as on Windows).
const common = ["--host", "127.0.0.1", "--port", String(PORT), "--strictPort"];
const viteArgs = dev ? [viteBin, ...common] : [viteBin, "preview", ...common];
const server = spawn(process.execPath, viteArgs, { stdio: "inherit" });

console.log(`\nOpen this on your phone (it must be signed in to Tailscale):\n\n  https://${host}:${HTTPS_PORT}/\n`);

let stopped = false;
function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  // Only this app's port: other apps served from this machine keep running.
  spawnSync(tailscale, ["serve", `--https=${HTTPS_PORT}`, "off"], { stdio: "inherit" });
  if (server.exitCode === null) server.kill();
  process.exit(code);
}
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
// If Vite stops by itself (for example "port in use"), pass its exit code on.
server.on("exit", (code) => stop(code ?? 1));
