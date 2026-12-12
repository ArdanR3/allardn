import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DownloadJobSchema, type DownloadJob } from "@allardn/shared";

const HISTORY_FILENAME = "history.json";

export class HistoryStore {
  private readonly filePath: string;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.filePath = path.join(dataDir, HISTORY_FILENAME);
  }

  public get historyPath(): string {
    return this.filePath;
  }

  public async load(): Promise<DownloadJob[]> {
    try {
      const raw = await fs.readFile(this.filePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const jobs: DownloadJob[] = [];
      for (const item of parsed) {
        const result = DownloadJobSchema.safeParse(item);
        if (result.success) {
          jobs.push(result.data);
        }
      }
      return jobs;
    } catch {
      return [];
    }
  }

  public async save(jobs: DownloadJob[]): Promise<void> {
    const serialized = JSON.stringify(jobs, null, 2);
    const run = this.writeChain.then(async () => {
      await fs.mkdir(this.dataDir, { recursive: true });
      const tmpPath = path.join(
        this.dataDir,
        `${HISTORY_FILENAME}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
      );
      await fs.writeFile(tmpPath, serialized, "utf8");
      try {
        await fs.rename(tmpPath, this.filePath);
      } catch {
        // Fallback for Windows atomic rename contention
        await fs.copyFile(tmpPath, this.filePath);
        await fs.unlink(tmpPath).catch(() => undefined);
      }
    });

    this.writeChain = run.catch(() => undefined);
    return run;
  }
}
