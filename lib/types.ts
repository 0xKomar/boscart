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

export type PaymentSummary = {
  connected: boolean;
  provider: "stripe" | "shop_pay" | "none";
  brand?: string;
  last4?: string;
  funding?: string;
  mode?: "test" | "live";
};

export type UserMemory = {
  recentSearches: string[];
  recentPurchases: string[];
  updatedAt: string | null;
};

export type AccountSnapshot = {
  profile: BuyerProfile | null;
  payment: PaymentSummary;
  memory: UserMemory;
  capabilities: {
    stripeSetup: boolean;
    stripeMode: "test" | "live" | "none";
    autonomousTestPurchase: boolean;
    delegatedCheckout: boolean;
    googleShopping: boolean;
    onlineSearch: boolean;
  };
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
  source: "shopify_ucp" | "demo" | "google_shopping" | "openai_web";
  checkoutMode: "agentic_ready" | "external";
  fetchedAt: string;
};

export type RankedOffer = Offer & {
  rank: number;
  matchScore: number;
  matchReason: string;
  autonomousEligible: boolean;
  // Embedding matching-engine cosine similarity to the buyer intent (0..1).
  similarity?: number;
  // Accuracy auditor agent: how well the offer meets the buyer's stated specs.
  accuracyScore?: number;
  accuracyVerdict?: "strong" | "partial" | "risky";
  accuracyNote?: string;
};

export type ShoppingIntent = {
  searchQuery: string;
  summary: string;
  maxPriceMinor: number | null;
  currency: string;
  priorities: string[];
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
