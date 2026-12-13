import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const webDir = path.resolve("apps/web");
const staticSrc = path.join(webDir, ".next", "static");
const publicSrc = path.join(webDir, "public");
const standaloneWebDir = path.join(webDir, ".next", "standalone", "apps", "web");
const staticDest = path.join(standaloneWebDir, ".next", "static");
const publicDest = path.join(standaloneWebDir, "public");
const serverEntry = path.join(standaloneWebDir, "server.js");

if (!fs.existsSync(serverEntry)) {
  console.error("Standalone Next.js build not found. Run `npm run build:web` first.");
  process.exit(1);
}

if (fs.existsSync(staticSrc)) {
  fs.mkdirSync(path.dirname(staticDest), { recursive: true });
  fs.cpSync(staticSrc, staticDest, { recursive: true, force: true });
}

if (fs.existsSync(publicSrc)) {
  fs.mkdirSync(path.dirname(publicDest), { recursive: true });
  fs.cpSync(publicSrc, publicDest, { recursive: true, force: true });
}

const child = spawn(process.execPath, [serverEntry], {
  cwd: path.join(webDir, ".next", "standalone"),
  env: {
    ...process.env,
    HOSTNAME: process.env.HOSTNAME || "127.0.0.1",
    PORT: process.env.PORT || "3000",
    NODE_ENV: "production",
  },
  stdio: "inherit",
});

const shutdown = () => {
  child.kill("SIGTERM");
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
child.on("exit", (code) => process.exit(code ?? 0));
