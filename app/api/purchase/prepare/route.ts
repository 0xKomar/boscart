import { NextResponse } from "next/server";
import { ApprovalError, createApproval } from "@/lib/approval-store";
import { OfferResolutionError, resolveFreshOffer } from "@/lib/offers";
import type { SelectedOption } from "@/lib/types";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    productId?: string;
    variantId?: string;
    selected?: SelectedOption[];
    quantity?: number;
    country?: string;
  };
  if (!body.productId) return NextResponse.json({ error: "productId is required" }, { status: 400 });
  const quantity = Number(body.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 5) {
    return NextResponse.json({ error: "quantity must be an integer from 1 to 5" }, { status: 400 });
  }

  try {
    const { offer, mode } = await resolveFreshOffer({ ...body, productId: body.productId });
    if (offer.availability !== "in_stock") {
      return NextResponse.json({ error: "Selected product is out of stock" }, { status: 409 });
    }
    const approval = createApproval({ offer, selectedOptions: offer.selectedOptions, quantity });
    return NextResponse.json({ approval, mode });
  } catch (error) {
    const status = error instanceof OfferResolutionError || error instanceof ApprovalError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Could not prepare purchase";
    return NextResponse.json({ error: message }, { status });
  }
}
