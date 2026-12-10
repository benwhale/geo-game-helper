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

const PORT = 4173;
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

// https://<host>/ -> http://localhost:PORT, in the background.
// The first time, Tailscale may print a link to turn on HTTPS for your tailnet.
run(tailscale, ["serve", "--bg", "--yes", String(PORT)], { shell: false });

const viteArgs = dev
  ? ["vite", "--port", String(PORT), "--strictPort"]
  : ["vite", "preview", "--port", String(PORT), "--strictPort"];
const server = spawn("npx", viteArgs, { stdio: "inherit", shell: process.platform === "win32" });

console.log(`\nOpen this on your phone (it must be signed in to Tailscale):\n\n  https://${host}/\n`);

let stopped = false;
function stop() {
  if (stopped) return;
  stopped = true;
  spawnSync(tailscale, ["serve", "--https=443", "off"], { stdio: "inherit" });
  server.kill();
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
server.on("exit", stop);
