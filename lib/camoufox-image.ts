import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const HARNESS_DIR = path.join(process.cwd(), "agent-harness");
const VENV_PYTHON = process.platform === "win32"
  ? path.join(HARNESS_DIR, ".venv", "Scripts", "python.exe")
  : path.join(HARNESS_DIR, ".venv", "bin", "python");
const PYTHON = process.env.HARNESS_PYTHON || (existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3");
const RESULT_MARKER = "__IMAGE_CANDIDATES__ ";
const MAX_BROWSER_WORKERS = 2;

let activeWorkers = 0;
const waiting: Array<() => void> = [];

async function acquireWorker() {
  if (activeWorkers < MAX_BROWSER_WORKERS) {
    activeWorkers += 1;
    return;
  }
  await new Promise<void>((resolve) => waiting.push(resolve));
  activeWorkers += 1;
}

function releaseWorker() {
  activeWorkers = Math.max(0, activeWorkers - 1);
  waiting.shift()?.();
}

export type BrowserImageResult = {
  candidates: string[];
  image?: { bytes: Uint8Array; type: string };
};

async function runExtractor(pageUrl: string, timeoutMs: number): Promise<BrowserImageResult> {
  const taskDir = await mkdtemp(path.join(tmpdir(), "boscart-image-"));
  const outputPath = path.join(taskDir, "product-image.bin");
  try {
    return await new Promise<BrowserImageResult>((resolve) => {
      let stdout = "";
      let settled = false;
      const child = spawn(PYTHON, ["image_extract.py", "--url", pageUrl, "--output", outputPath], {
        cwd: HARNESS_DIR,
        env: {
          ...process.env,
          ENGINE: process.env.IMAGE_BROWSER_ENGINE || process.env.BROWSER_AGENT_ENGINE || "camoufox",
          HEADLESS: "1",
        },
        stdio: ["ignore", "pipe", "ignore"],
      });
      const finish = async (result: BrowserImageResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (result.image?.type) {
          try {
            result.image.bytes = new Uint8Array(await readFile(outputPath));
          } catch {
            delete result.image;
          }
        }
        resolve({ ...result, candidates: result.candidates.slice(0, 16) });
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        void finish({ candidates: [] });
      }, timeoutMs);
      child.stdout.on("data", (chunk) => {
        if (stdout.length < 256_000) stdout += chunk.toString();
      });
      child.on("error", () => { void finish({ candidates: [] }); });
      child.on("close", () => {
        const line = stdout.split("\n").reverse().find((value) => value.startsWith(RESULT_MARKER));
        if (!line) return void finish({ candidates: [] });
        try {
          const parsed = JSON.parse(line.slice(RESULT_MARKER.length)) as { candidates?: unknown; imageType?: unknown };
          void finish({
            candidates: Array.isArray(parsed.candidates) ? parsed.candidates.filter((value): value is string => typeof value === "string") : [],
            image: typeof parsed.imageType === "string" && parsed.imageType.startsWith("image/")
              ? { bytes: new Uint8Array(), type: parsed.imageType }
              : undefined,
          });
        } catch {
          void finish({ candidates: [] });
        }
      });
    });
  } finally {
    await rm(taskDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function extractImagesWithCamoufox(pageUrl: string, timeoutMs = 22_000): Promise<BrowserImageResult> {
  if (process.env.IMAGE_BROWSER_FALLBACK === "0") return { candidates: [] };
  await acquireWorker();
  try {
    return await runExtractor(pageUrl, timeoutMs);
  } finally {
    releaseWorker();
  }
}
