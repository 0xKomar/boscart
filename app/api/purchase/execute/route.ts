import { NextResponse } from "next/server";
import { ApprovalError, consumeStoredPurchase } from "@/lib/approval-store";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { approvalId?: string };
  if (!body.approvalId) return NextResponse.json({ error: "approvalId is required" }, { status: 400 });
  try {
    const approval = consumeStoredPurchase(body.approvalId);
    return NextResponse.json({ approval, checkoutUrl: approval.checkoutUrl });
  } catch (error) {
    const status = error instanceof ApprovalError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not open checkout";
    return NextResponse.json({ error: message }, { status });
  }
}
