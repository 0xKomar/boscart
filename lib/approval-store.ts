import type { Offer, PurchaseApproval, SelectedOption } from "./types";

type ApprovalMap = Map<string, PurchaseApproval>;
const globalStore = globalThis as typeof globalThis & { __parcelApprovals?: ApprovalMap };
const approvals = globalStore.__parcelApprovals ?? new Map<string, PurchaseApproval>();
globalStore.__parcelApprovals = approvals;

export class ApprovalError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
  }
}

function currentApproval(approvalId: string) {
  const approval = approvals.get(approvalId);
  if (!approval) throw new ApprovalError("Approval not found", 404);
  if (new Date(approval.expiresAt).getTime() <= Date.now()) {
    const expired = { ...approval, status: "expired" as const };
    approvals.set(approvalId, expired);
    throw new ApprovalError("Approval expired. Refresh totals and approve again.", 410);
  }
  return approval;
}

export function createApproval(input: {
  offer: Offer;
  selectedOptions: SelectedOption[];
  quantity: number;
}) {
  const totalMinor = (input.offer.price.amountMinor + (input.offer.shippingMinor ?? 0)) * input.quantity;
  if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
    throw new ApprovalError("Merchant returned an invalid total", 422);
  }

  const approval: PurchaseApproval = {
    approvalId: crypto.randomUUID(),
    status: "awaiting_approval",
    offer: input.offer,
    selectedOptions: input.selectedOptions,
    quantity: input.quantity,
    totalMinor,
    totalKind: input.offer.shippingMinor === null ? "subtotal" : "maximum",
    currency: input.offer.price.currency,
    expiresAt: new Date(Date.now() + 2 * 60 * 1000).toISOString(),
    usedAt: null,
    checkoutUrl: input.offer.checkoutUrl ?? input.offer.productUrl,
  };
  approvals.set(approval.approvalId, approval);
  return approval;
}

export function approveStoredPurchase(approvalId: string) {
  const approval = currentApproval(approvalId);
  if (approval.status !== "awaiting_approval") {
    throw new ApprovalError("Approval is not awaiting confirmation");
  }
  const approved = { ...approval, status: "approved" as const };
  approvals.set(approvalId, approved);
  return approved;
}

function safeCheckoutUrl(raw: string | undefined, offer: Offer) {
  if (!raw) throw new ApprovalError("Merchant checkout URL is unavailable", 422);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApprovalError("Merchant checkout URL is invalid", 422);
  }
  if (url.protocol !== "https:") throw new ApprovalError("Merchant checkout must use HTTPS", 422);
  const productHost = new URL(offer.productUrl).hostname;
  const sellerHost = offer.seller.domain.replace(/^https?:\/\//, "").split("/")[0];
  const allowed =
    url.hostname === productHost ||
    url.hostname === sellerHost ||
    url.hostname.endsWith(".myshopify.com") ||
    url.hostname === "checkout.shopify.com";
  if (!allowed) throw new ApprovalError("Checkout host does not match the verified merchant", 422);
  return url.toString();
}

export function consumeStoredPurchase(approvalId: string) {
  const approval = currentApproval(approvalId);
  if (approval.status !== "approved" || approval.usedAt) {
    throw new ApprovalError("Approval was not approved or was already used");
  }
  const checkoutUrl = safeCheckoutUrl(approval.checkoutUrl, approval.offer);
  const consumed: PurchaseApproval = {
    ...approval,
    status: "user_action_required",
    usedAt: new Date().toISOString(),
    checkoutUrl,
  };
  approvals.set(approvalId, consumed);
  return consumed;
}
