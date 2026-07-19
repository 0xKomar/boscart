// Browser-agent fallback bridge.
//
// When a merchant does not expose delegated agentic checkout / API handling
// (Shopify UCP, delegated Stripe token), we fall back to driving the merchant's
// own site with the Python browser harness in `agent-harness/`. This module
// spawns that harness on a product link and returns a structured outcome.
//
// The harness runs `observe -> decide (OpenAI vision) -> act -> recover` and
// stops before the final pay step by default: we reach the order-review page
// and hand off, we never type card numbers into an unrelated merchant.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type BrowserAgentOutcome =
  | "done"
  | "handoff"
  | "stuck"
  | "max_steps"
  | "protocol_track_a"
  | "error"
  | "timeout"
  | "unknown";

export type BrowserAgentResult = {
  outcome: BrowserAgentOutcome;
  reason: string;
  steps: number;
  url: string;
  artifactsDir: string | null;
  tokens?: number;
  cacheHits?: number;
  plannerCalls?: number;
  costUsd?: number;
  milestones?: string[];
  raw?: string;
};

export type BrowserBuyer = Record<string, string>;

const HARNESS_DIR = path.join(process.cwd(), "agent-harness");
const VENV_PYTHON = process.platform === "win32"
  ? path.join(HARNESS_DIR, ".venv", "Scripts", "python.exe")
  : path.join(HARNESS_DIR, ".venv", "bin", "python");
// Prefer project-local harness runtime. System Python commonly lacks Camoufox,
// Playwright, PyYAML, and OpenAI even when agent-harness/.venv is fully set up.
const PYTHON = process.env.HARNESS_PYTHON || (existsSync(VENV_PYTHON) ? VENV_PYTHON : "python3");
const RESULT_MARKER = "__HARNESS_RESULT__ ";

export type RunBrowserAgentOptions = {
  url: string;
  goal?: string;
  buyer?: BrowserBuyer;
  /** Reach checkout and hand off instead of paying. Default true (safe). */
  stopBeforePay?: boolean;
  /** Run without a visible window. Default true (backend); pass false to watch. */
  headless?: boolean;
  engine?: "camoufox" | "chromium" | "firefox";
  maxSteps?: number;
  timeoutMs?: number;
  /** Fixed artifacts dir name (runs/<runId>) so a caller can stream the preview. */
  runId?: string;
  /** Non-secret user preferences (delivery/payment method, ...) passed to the planner. */
  prefs?: Record<string, string>;
};

export function runBrowserAgent(opts: RunBrowserAgentOptions): Promise<BrowserAgentResult> {
  const {
    url,
    goal,
    buyer,
    stopBeforePay = true,
    headless = true,
    engine,
    maxSteps = 40,
    timeoutMs = 180_000,
    runId,
    prefs,
  } = opts;

  const args = ["runner.py", "--url", url, "--json", "--max-steps", String(maxSteps)];
  if (goal) args.push("--goal", goal);
  if (stopBeforePay) args.push("--stop-before-pay");
  if (engine) args.push("--engine", engine);
  if (runId) args.push("--run-id", runId);

  const env = { ...process.env };
  env.HEADLESS = headless ? "1" : "0";
  if (buyer && Object.keys(buyer).length) env.HARNESS_BUYER_JSON = JSON.stringify(buyer);
  if (prefs && Object.keys(prefs).length) env.HARNESS_PREFS_JSON = JSON.stringify(prefs);

  return new Promise<BrowserAgentResult>((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn(PYTHON, args, { cwd: HARNESS_DIR, env });

    const finish = (result: BrowserAgentResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        outcome: "timeout",
        reason: `Browser agent exceeded ${timeoutMs}ms`,
        steps: 0,
        url,
        artifactsDir: null,
        raw: stdout,
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));

    child.on("error", (err) =>
      finish({
        outcome: "error",
        reason: `Failed to start browser agent (${PYTHON}): ${err.message}`,
        steps: 0,
        url,
        artifactsDir: null,
        raw: stdout,
      }),
    );

    child.on("close", (code) => {
      const line = stdout
        .split("\n")
        .reverse()
        .find((l) => l.startsWith(RESULT_MARKER));
      if (line) {
        try {
          const parsed = JSON.parse(line.slice(RESULT_MARKER.length)) as {
            outcome?: string;
            reason?: string;
            steps?: number;
            url?: string;
            artifacts_dir?: string | null;
            artifactsDir?: string | null;
            tokens?: { total?: number } | number;
            cache_hits?: number;
            planner_calls?: number;
            cost_usd?: number;
            milestones?: string[];
          };
          const tok = typeof parsed.tokens === "object" ? parsed.tokens?.total : parsed.tokens;
          return finish({
            outcome: (parsed.outcome as BrowserAgentOutcome) ?? "unknown",
            reason: parsed.reason ?? "",
            steps: parsed.steps ?? 0,
            url: parsed.url ?? url,
            artifactsDir: parsed.artifacts_dir ?? parsed.artifactsDir ?? null,
            tokens: tok,
            cacheHits: parsed.cache_hits,
            plannerCalls: parsed.planner_calls,
            costUsd: parsed.cost_usd,
            milestones: parsed.milestones,
            raw: stdout,
          });
        } catch {
          /* fall through to the generic result below */
        }
      }
      finish({
        outcome: code === 0 ? "unknown" : "error",
        reason:
          stderr.trim().split("\n").slice(-3).join(" ") ||
          `Browser agent exited with code ${code} and no result line`,
        steps: 0,
        url,
        artifactsDir: null,
        raw: stdout,
      });
    });
  });
}

// Map the app's BuyerProfile onto the flat vault keys the harness/skills use as
// {{vault.key}} placeholders. Values only leave the process for the merchant's
// own form fields (never to the planner LLM).
export function buyerFromProfile(profile: {
  fullName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  country: string;
}): BrowserBuyer {
  const parts = profile.fullName.trim().split(/\s+/).filter(Boolean);
  const firstName = parts[0] ?? "";
  const lastName = parts.slice(1).join(" ");
  return {
    first_name: firstName,
    last_name: lastName,
    full_name: profile.fullName,
    email: profile.email,
    phone: profile.phone,
    street: profile.addressLine1,
    address_line1: profile.addressLine1,
    address_line2: profile.addressLine2 ?? "",
    apartment: profile.addressLine2 ?? "",
    zip: profile.postalCode,
    postal_code: profile.postalCode,
    city: profile.city,
    country: profile.country,
  };
}
