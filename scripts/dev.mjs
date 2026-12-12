import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const npmBin = isWin ? "npm.cmd" : "npm";

function startService(label, workspaceArgs) {
  const child = spawn(npmBin, workspaceArgs, {
    stdio: ["ignore", "pipe", "pipe"],
    shell: isWin,
    env: process.env,
  });

  const prefix = `[${label}] `;
  child.stdout?.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.length > 0) process.stdout.write(`${prefix}${line}\n`);
    }
  });
  child.stderr?.on("data", (chunk) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.length > 0) process.stderr.write(`${prefix}${line}\n`);
    }
  });

  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      process.stderr.write(`${prefix}exited with code ${code}\n`);
    }
  });

  return child;
}

const api = startService("api", ["--workspace=@allardn/api", "run", "dev"]);
const web = startService("web", ["--workspace=@allardn/web", "run", "dev"]);

const shutdown = () => {
  api.kill("SIGTERM");
  web.kill("SIGTERM");
  setTimeout(() => process.exit(0), 300);
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
