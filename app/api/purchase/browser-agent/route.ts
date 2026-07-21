import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getAccount } from "@/lib/account-store";
import { OfferResolutionError, resolveFreshOffer } from "@/lib/offers";
import { buyerFromProfile, runBrowserAgent } from "@/lib/browser-agent";
import type { SelectedOption } from "@/lib/types";

// Driving a real browser can take a couple of minutes. Force the Node runtime
// (child_process is unavailable on the edge runtime).
export const runtime = "nodejs";
export const maxDuration = 300;

// Fallback checkout for merchants that do NOT expose delegated agentic payment
// (Google Shopping, arbitrary web offers, non-demo Shopify). Instead of failing,
// we open the merchant's own product link with the browser harness, fill the
// logged-in buyer's data, and reach the order-review / payment page.
export async function POST(request: Request) {
  const account = await getAccount();
  if (!account) return NextResponse.json({ error: "Sign in first", code: "auth_required" }, { status: 401 });
  if (!account.profile) {
    return NextResponse.json({ error: "Complete account setup first", code: "account_required" }, { status: 409 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    url?: string;
    productId?: string;
    variantId?: string;
    selected?: SelectedOption[];
    country?: string;
    goal?: string;
    title?: string;
    stopBeforePay?: boolean;
    headless?: boolean;
    maxSteps?: number;
    timeoutMs?: number;
    runId?: string;
    prefs?: Record<string, string>;
  };

  const runId =
    typeof body.runId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.runId) ? body.runId : undefined;

  let url = typeof body.url === "string" ? body.url.trim() : "";
  let title = typeof body.title === "string" ? body.title : "";

  // If only a productId is given, resolve a fresh offer to get the product link.
  if (!url && body.productId) {
    try {
      const { offer } = await resolveFreshOffer({
        productId: body.productId,
        variantId: body.variantId,
        selected: body.selected,
        country: body.country,
      });
      url = offer.productUrl;
      title = title || offer.title;
    } catch (error) {
      const status = error instanceof OfferResolutionError ? error.status : 500;
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Could not resolve product link" },
        { status },
      );
    }
  }

  if (!url || !/^https?:\/\//i.test(url)) {
    return NextResponse.json({ error: "A valid product url or productId is required" }, { status: 400 });
  }

  if (body.stopBeforePay === false) {
    try {
      const vaultPath = path.join(process.cwd(), "agent-harness", "vault.json");
      const vault = JSON.parse(await readFile(vaultPath, "utf8")) as { sandbox_card?: Record<string, string> };
      const card = vault.sandbox_card;
      if (!card?.card_number || !card.exp_month || !card.exp_year || !card.cvc || !card.name_on_card) {
        throw new Error("missing card fields");
      }
    } catch {
      return NextResponse.json(
        { error: "Add a checkout agent card in Personal details first", code: "harness_card_required" },
        { status: 409 },
      );
    }
  }

  const result = await runBrowserAgent({
    url,
    goal:
      body.goal ??
      (title
        ? `Buy "${title}": add it to the cart and reach the order-review / payment page.`
        : undefined),
    buyer: buyerFromProfile(account.profile),
    stopBeforePay: body.stopBeforePay ?? true,
    // BROWSER_AGENT_HEADFUL=true opens a visible Camoufox window so you can watch
    // the checkout locally; otherwise it runs headless (backend default).
    headless: process.env.BROWSER_AGENT_HEADFUL === "true" ? false : (body.headless ?? true),
    // Camoufox is the installed stealth engine. Chromium remains an explicit
    // opt-in when CDP screencast video is preferred over per-step screenshots.
    engine: (process.env.BROWSER_AGENT_ENGINE ?? "camoufox") as "camoufox" | "chromium" | "firefox",
    maxSteps: typeof body.maxSteps === "number" ? body.maxSteps : undefined,
    timeoutMs: typeof body.timeoutMs === "number" ? body.timeoutMs : undefined,
    runId,
    prefs: body.prefs && typeof body.prefs === "object" ? body.prefs : undefined,
  });

  const reachedCheckout = result.outcome === "done" || result.outcome === "handoff";
  const httpStatus = result.outcome === "error" || result.outcome === "timeout" ? 502 : 200;

  return NextResponse.json(
    {
      mode: "browser_agent",
      handledVia: "browser_fallback",
      status: result.outcome === "done" ? "completed" : reachedCheckout ? "handed_off" : "incomplete",
      reachedCheckout,
      outcome: result.outcome,
      reason: result.reason,
      steps: result.steps,
      productUrl: result.url,
      artifactsDir: result.artifactsDir,
      tokens: result.tokens,
      cacheHits: result.cacheHits,
      plannerCalls: result.plannerCalls,
      costUsd: result.costUsd,
      milestones: result.milestones,
      ...(httpStatus === 502
        ? {
            error: result.reason || "Browser agent failed",
            code: `browser_agent_${result.outcome}`,
          }
        : {}),
    },
    { status: httpStatus },
  );
}
