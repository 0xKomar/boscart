import { NextResponse } from "next/server";
import { ApprovalError, approveStoredPurchase } from "@/lib/approval-store";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { approvalId?: string };
  if (!body.approvalId) return NextResponse.json({ error: "approvalId is required" }, { status: 400 });
  try {
    return NextResponse.json({ approval: approveStoredPurchase(body.approvalId) });
  } catch (error) {
    const status = error instanceof ApprovalError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not approve purchase";
    return NextResponse.json({ error: message }, { status });
  }
}
