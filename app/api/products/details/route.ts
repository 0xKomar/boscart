import { NextResponse } from "next/server";
import { OfferResolutionError, resolveFreshOffer } from "@/lib/offers";
import type { SelectedOption } from "@/lib/types";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as {
    productId?: string;
    variantId?: string;
    selected?: SelectedOption[];
    country?: string;
  };
  if (!body.productId) return NextResponse.json({ error: "productId is required" }, { status: 400 });

  try {
    const result = await resolveFreshOffer({ ...body, productId: body.productId });
    return NextResponse.json(result);
  } catch (error) {
    const status = error instanceof OfferResolutionError ? error.status : 500;
    const message = error instanceof Error ? error.message : "Product lookup failed";
    return NextResponse.json({ error: message }, { status });
  }
}
