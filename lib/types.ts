export type SelectedOption = { name: string; label: string };

export type BuyerProfile = {
  fullName: string;
  email: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  postalCode: string;
  country: string;
};

export type AccountSettings = {
  buyer: BuyerProfile;
  preferredWallet: "shop_pay" | "merchant_wallet";
  billingSameAsShipping: boolean;
  allowConversationalApproval: boolean;
  automaticCheckoutWhenSupported: boolean;
};

export type Offer = {
  offerId: string;
  productId: string;
  variantId: string;
  title: string;
  description: string;
  imageUrl: string;
  seller: {
    name: string;
    domain: string;
  };
  price: {
    amountMinor: number;
    currency: string;
  };
  shippingMinor: number | null;
  availability: "in_stock" | "out_of_stock" | "unknown";
  rating: number;
  reviewCount: number;
  shippingEstimate: string;
  options: Array<{ name: string; values: string[] }>;
  selectedOptions: SelectedOption[];
  productUrl: string;
  checkoutUrl?: string;
  source: "shopify_ucp" | "demo" | "google_shopping";
  checkoutMode: "agentic_ready" | "external";
  fetchedAt: string;
};

export type PurchaseApproval = {
  approvalId: string;
  status: "awaiting_approval" | "approved" | "user_action_required" | "completed" | "expired";
  offer: Offer;
  selectedOptions: SelectedOption[];
  quantity: number;
  totalMinor: number;
  totalKind: "maximum" | "subtotal";
  currency: string;
  expiresAt: string;
  usedAt: string | null;
  checkoutUrl?: string;
};
