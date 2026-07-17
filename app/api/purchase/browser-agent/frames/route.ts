import { NextResponse } from "next/server";
import { promises as fs } from "node:fs";
import path from "node:path";

// Live-preview feed for a browser-agent run. The harness writes a screenshot per
// step to agent-harness/runs/<runId>/NN.png; the client polls this while the
// checkout is in flight and renders the newest frame.
export const runtime = "nodejs";

export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get("id") ?? "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return NextResponse.json({ error: "bad id" }, { status: 400 });
  }
  const dir = path.join(process.cwd(), "agent-harness", "runs", id);

  // Checkout milestone progress (written by the harness each step).
  let status: unknown = null;
  try {
    status = JSON.parse(await fs.readFile(path.join(dir, "status.json"), "utf-8"));
  } catch {
    /* no status yet */
  }

  // Prefer the continuously-updated screencast frame (Chromium live video).
  try {
    const bytes = await fs.readFile(path.join(dir, "live.jpg"));
    return NextResponse.json({
      frame: `data:image/jpeg;base64,${bytes.toString("base64")}`,
      file: "live.jpg",
      live: true,
      status,
    });
  } catch {
    /* no live frame yet — fall back to the per-step PNGs below */
  }

  let pngs: string[];
  try {
    pngs = (await fs.readdir(dir)).filter((f) => f.toLowerCase().endsWith(".png"));
  } catch {
    // Dir not created yet (run just starting) — no frame available.
    return NextResponse.json({ frame: null, count: 0, status });
  }
  if (!pngs.length) return NextResponse.json({ frame: null, count: 0, status });

  // Newest by mtime so terminal frames (NN-done.png, NN-handoff.png) win.
  const stated = await Promise.all(
    pngs.map(async (f) => ({ f, m: (await fs.stat(path.join(dir, f))).mtimeMs })),
  );
  stated.sort((a, b) => a.m - b.m);
  const latest = stated[stated.length - 1].f;
  const bytes = await fs.readFile(path.join(dir, latest));

  return NextResponse.json({
    frame: `data:image/png;base64,${bytes.toString("base64")}`,
    file: latest,
    count: pngs.length,
    status,
  });
}
