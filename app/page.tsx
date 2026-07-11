"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowsIn,
  ArrowsOut,
  ChatCircleDots,
  Check,
  CreditCard,
  GlobeHemisphereWest,
  LockKey,
  MagnifyingGlass,
  MapPin,
  Microphone,
  ShieldCheck,
  ShoppingBagOpen,
  SignOut,
  Sparkle,
  SpinnerGap,
  Stop,
  Tag,
  User,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { AccountSnapshot, BuyerProfile, RankedOffer, ShoppingIntent } from "@/lib/types";

type View = "boot" | "auth" | "details" | "payment" | "home" | "searching" | "results";
type SearchSources = { shopify: number; googleShopping: number; onlineAgent: number; pepper: number; model: string };
type PurchaseState =
  | { kind: "idle" }
  | { kind: "confirm"; offer: RankedOffer; command: string }
  | { kind: "working"; message: string; frame?: string; live?: boolean }
  | { kind: "done"; reference: string; mode: string; title?: string }
  | { kind: "handoff"; title: string; seller: string; message: string; productUrl: string }
  | { kind: "blocked"; message: string; code?: string };

type ChatMessage = { id: string; role: "user" | "assistant"; text: string; offerTitle?: string };

const blankProfile: BuyerProfile = {
  fullName: "",
  email: "",
  phone: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  postalCode: "",
  country: "PL",
};

const loadingStages = [
  {
    label: "Understanding your request",
    agent: "Intent agent",
    steps: ["Reading what you asked for", "Extracting budget and constraints", "Locking country and currency"],
  },
  {
    label: "Searching the whole web",
    agent: "Discovery agent",
    steps: ["Querying stores across the internet", "Scanning retailers and marketplaces", "Opening product pages", "Pulling live prices and stock"],
  },
  {
    label: "Matching and selecting five best",
    agent: "Matching + selector agents",
    steps: ["Embedding your intent", "Scoring semantic similarity", "Shortlisting closest matches", "Selecting the top five"],
  },
  {
    label: "Auditing accuracy to your specs",
    agent: "Accuracy auditor",
    steps: ["Checking budget fit", "Verifying specs and availability", "Scoring match to your needs"],
  },
];

function money(amountMinor: number, currency: string) {
  return new Intl.NumberFormat("en-PL", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong";
}

async function jsonRequest<T>(path: string, body?: unknown) {
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!response.ok) {
    const error = new Error(data.error ?? `Request failed (${response.status})`) as Error & { code?: string };
    error.code = data.code;
    throw error;
  }
  return data;
}

function isPurchaseCommand(value: string) {
  const raw = value.trim().toLowerCase();
  if (raw.includes("?")) return false;
  const normalized = raw.replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  // Skip questions about buying ("can I buy this elsewhere", "how do I order").
  if (/^(how|where|can|could|is|are|does|do|what|why|which|should|would|will)\b/.test(normalized)) return false;
  return /\b(buy|purchase|order|checkout)\b/.test(normalized);
}

function Brand() {
  return (
    <div className="brand" aria-label="Boscart home">
      <span className="brand-glyph"><img src="/cart-logo.jpg" alt="" /></span>
      <span>Boscart</span>
    </div>
  );
}

function DictationButton({
  active,
  disabled,
  onClick,
  label,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`icon-action ${active ? "recording" : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={active ? "Stop dictation" : label}
    >
      {active ? <Stop weight="fill" /> : <Microphone weight="bold" />}
    </button>
  );
}

function AuthView({
  busy,
  error,
  onSubmit,
}: {
  busy: boolean;
  error: string;
  onSubmit: (mode: "login" | "signup", email: string, password: string) => void;
}) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const signup = mode === "signup";

  return (
    <main className="onboarding-shell">
      <section className="onboarding-form-panel">
        <header className="onboarding-header"><Brand /><span>{signup ? "Create account" : "Welcome back"}</span></header>
        <div className="onboarding-copy">
          <span className="onboarding-count">Step 1</span>
          <h1>{signup ? "Create your Boscart account" : "Sign in to Boscart"}</h1>
          <p>{signup ? "One account keeps your delivery details and payment ready for every purchase." : "Your saved details and payment are waiting."}</p>
        </div>
        <form className="details-form" onSubmit={(event) => { event.preventDefault(); onSubmit(mode, email, password); }}>
          <label className="field full-field">
            <span>Email</span>
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
          </label>
          <label className="field full-field">
            <span>Password</span>
            <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={signup ? "new-password" : "current-password"} minLength={8} required />
          </label>
          {signup && <p className="field-hint">At least 8 characters.</p>}
          {error && <div className="form-error" role="alert"><WarningCircle />{error}</div>}
          <button className="primary-button full-field" type="submit" disabled={busy}>
            {busy ? <SpinnerGap className="spin" /> : <LockKey weight="bold" />}
            {signup ? "Create account" : "Sign in"}
          </button>
        </form>
        <button className="text-link" type="button" onClick={() => setMode(signup ? "login" : "signup")}>
          {signup ? "Already have an account? Sign in" : "New here? Create an account"}
        </button>
      </section>
      <BrandAside headline={<>Tell it what to&nbsp;buy.<br />It finds the best&nbsp;five.</>} sub="Boscart searches the whole web, matches offers to your needs, and prepares checkout." />
    </main>
  );
}

function BrandAside({ headline, sub }: { headline: ReactNode; sub: string }) {
  return (
    <aside className="onboarding-visual" aria-hidden="true">
      <span className="visual-brandmark"><img src="/cart-logo.jpg" alt="" /></span>
      <h2 className="visual-headline">{headline}</h2>
      <p className="visual-sub">{sub}</p>
      <div className="visual-note"><ShieldCheck weight="fill" /><span>Encrypted account &amp; checkout</span></div>
    </aside>
  );
}

function DetailsOnboarding({
  initial,
  busy,
  error,
  onSubmit,
}: {
  initial: BuyerProfile;
  busy: boolean;
  error: string;
  onSubmit: (profile: BuyerProfile) => void;
}) {
  const [profile, setProfile] = useState(initial);
  const update = (key: keyof BuyerProfile, value: string) => {
    setProfile((current) => ({ ...current, [key]: value }));
  };

  return (
    <main className="onboarding-shell">
      <section className="onboarding-form-panel">
        <header className="onboarding-header"><Brand /><span>Personal details</span></header>
        <div className="onboarding-copy">
          <span className="onboarding-count">1 of 2</span>
          <h1>Where should we send it?</h1>
          <p>Save delivery details once. Boscart uses them only to prepare your purchase.</p>
        </div>
        <form className="details-form" onSubmit={(event) => { event.preventDefault(); onSubmit(profile); }}>
          <label className="field full-field">
            <span>Full name</span>
            <input value={profile.fullName} onChange={(event) => update("fullName", event.target.value)} autoComplete="name" required />
          </label>
          <label className="field">
            <span>Email</span>
            <input type="email" value={profile.email} onChange={(event) => update("email", event.target.value)} autoComplete="email" required />
          </label>
          <label className="field">
            <span>Phone</span>
            <input type="tel" value={profile.phone} onChange={(event) => update("phone", event.target.value)} autoComplete="tel" />
          </label>
          <label className="field full-field">
            <span>Address</span>
            <input value={profile.addressLine1} onChange={(event) => update("addressLine1", event.target.value)} autoComplete="address-line1" required />
          </label>
          <label className="field full-field">
            <span>Apartment, suite, or floor</span>
            <input value={profile.addressLine2} onChange={(event) => update("addressLine2", event.target.value)} autoComplete="address-line2" />
          </label>
          <label className="field">
            <span>City</span>
            <input value={profile.city} onChange={(event) => update("city", event.target.value)} autoComplete="address-level2" required />
          </label>
          <label className="field">
            <span>Postal code</span>
            <input value={profile.postalCode} onChange={(event) => update("postalCode", event.target.value)} autoComplete="postal-code" required />
          </label>
          <label className="field full-field">
            <span>Country</span>
            <select value={profile.country} onChange={(event) => update("country", event.target.value)} autoComplete="country">
              <option value="PL">Poland</option>
              <option value="DE">Germany</option>
              <option value="GB">United Kingdom</option>
              <option value="US">United States</option>
            </select>
          </label>
          {error && <div className="form-error" role="alert"><WarningCircle />{error}</div>}
          <button className="primary-button full-field" type="submit" disabled={busy}>
            {busy ? <SpinnerGap className="spin" /> : null}
            Continue
            {!busy ? <ArrowRight weight="bold" /> : null}
          </button>
        </form>
      </section>
      <BrandAside headline={<>Where should we&nbsp;send it?</>} sub="Save delivery details once. Boscart reuses them only to prepare your purchase." />
    </main>
  );
}

function PaymentOnboarding({
  account,
  busy,
  error,
  onBack,
  onConnect,
  onPreview,
}: {
  account: AccountSnapshot;
  busy: boolean;
  error: string;
  onBack: () => void;
  onConnect: () => void;
  onPreview: () => void;
}) {
  return (
    <main className="payment-shell">
      <header className="payment-header"><Brand /><button className="quiet-button" onClick={onBack}><ArrowLeft />Back</button></header>
      <section className="payment-content">
        <span className="onboarding-count">2 of 2</span>
        <h1>Add a payment method</h1>
        <p>Stripe stores your card. Boscart receives only a token, card brand, and last four digits.</p>
        <button className="payment-option selected" type="button" onClick={onConnect} disabled={busy || !account.capabilities.stripeSetup}>
          <span className="payment-icon"><CreditCard weight="duotone" /></span>
          <span><strong>Debit card</strong><small>Visa, Mastercard, or supported debit network</small></span>
          <span className="radio-mark"><Check weight="bold" /></span>
        </button>
        <div className="payment-security">
          <LockKey weight="duotone" />
          <span><strong>Card details never touch Boscart.</strong> Stripe Checkout handles collection and required authentication.</span>
        </div>
        {!account.capabilities.stripeSetup && (
          <div className="provider-warning" role="status">
            <WarningCircle weight="fill" />
            <span>
              <strong>{account.capabilities.stripeMode === "live" ? "Live card setup is safety locked." : "Stripe is not configured."}</strong>{" "}
              {account.capabilities.stripeMode === "live"
                ? "Use a test key for the demo, or explicitly enable live setup after rotating the exposed key."
                : "Add a rotated Stripe test key directly to the local environment file."}
            </span>
          </div>
        )}
        {error && <div className="form-error" role="alert"><WarningCircle />{error}</div>}
        <button className="primary-button payment-connect" type="button" onClick={onConnect} disabled={busy || !account.capabilities.stripeSetup}>
          {busy ? <SpinnerGap className="spin" /> : <CreditCard weight="bold" />}
          Connect debit card
        </button>
        <button className="text-link" type="button" onClick={onPreview}>Preview without payment</button>
      </section>
    </main>
  );
}

function SearchComposer({
  value,
  onChange,
  onSubmit,
  recording,
  transcribing,
  onDictate,
  compact = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  recording: boolean;
  transcribing: boolean;
  onDictate: () => void;
  compact?: boolean;
}) {
  return (
    <div className={`search-composer ${compact ? "compact" : ""}`}>
      <textarea
        aria-label={compact ? "Shopping command" : "Shopping request"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            onSubmit();
          }
        }}
        rows={compact ? 1 : 2}
        placeholder={compact ? "Ask about this item or say: buy this one" : "A quiet keyboard under 300 PLN, compact, available in Poland"}
      />
      <div className="composer-controls">
        <DictationButton
          active={recording}
          disabled={transcribing}
          onClick={onDictate}
          label="Dictate request"
        />
        <button className="submit-action" type="button" onClick={onSubmit} disabled={!value.trim() || transcribing} aria-label="Submit">
          {transcribing ? <SpinnerGap className="spin" /> : <ArrowUp weight="bold" />}
        </button>
      </div>
    </div>
  );
}

function HomeView({
  account,
  query,
  setQuery,
  onSearch,
  recording,
  transcribing,
  onDictate,
  onAccount,
}: {
  account: AccountSnapshot;
  query: string;
  setQuery: (value: string) => void;
  onSearch: () => void;
  recording: boolean;
  transcribing: boolean;
  onDictate: () => void;
  onAccount: () => void;
}) {
  return (
    <main className="home-shell">
      <header className="app-header">
        <Brand />
        <button className="account-button" onClick={onAccount} aria-label="Open account">
          <span>{account.profile?.fullName?.split(" ").map((part) => part[0]).join("").slice(0, 2) || "P"}</span>
          <User weight="bold" />
        </button>
      </header>
      <section className="search-hero">
        <div className="hero-mark"><Sparkle weight="fill" /></div>
        <h1>Tell me what to buy for you</h1>
        <p>Describe the product, budget, and what matters. Voice records your request only.</p>
        <SearchComposer
          value={query}
          onChange={setQuery}
          onSubmit={onSearch}
          recording={recording}
          transcribing={transcribing}
          onDictate={onDictate}
        />
        <div className="source-row" aria-label="Search sources">
          <span><GlobeHemisphereWest weight="duotone" />Whole-web search</span>
          <span><Tag weight="duotone" />Live deal-site discounts</span>
          <span><Sparkle weight="duotone" />Multi-agent ranking</span>
          <span><ShieldCheck weight="duotone" />Accuracy audit</span>
        </div>
      </section>
    </main>
  );
}

function SearchingView({ stage, query }: { stage: number; query: string }) {
  const [subIndex, setSubIndex] = useState(0);
  useEffect(() => {
    setSubIndex(0);
    const steps = loadingStages[stage]?.steps ?? [];
    if (steps.length <= 1) return;
    const id = window.setInterval(() => setSubIndex((current) => (current + 1) % steps.length), 950);
    return () => window.clearInterval(id);
  }, [stage]);

  return (
    <main className="searching-shell">
      <header className="app-header"><Brand /><span className="secure-label"><ShieldCheck />Protected search</span></header>
      <section className="searching-content">
        <div className="search-orbit"><MagnifyingGlass weight="bold" /><span /></div>
        <h1>Finding your best five</h1>
        <p>{query}</p>
        <div className="stage-list" aria-live="polite">
          {loadingStages.map((item, index) => {
            const state = index < stage ? "done" : index === stage ? "active" : "";
            return (
              <div className={`stage-item ${state}`} key={item.label}>
                <span className="stage-status">{index < stage ? <Check weight="bold" /> : index === stage ? <SpinnerGap className="spin" /> : null}</span>
                <div className="stage-body">
                  <div className="stage-head"><span className="stage-label">{item.label}</span><span className="stage-agent">{item.agent}</span></div>
                  {index === stage && <span className="stage-substep" key={subIndex}>{item.steps[subIndex]}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </main>
  );
}

function OfferCard({ offer, active, setRef }: { offer: RankedOffer; active: boolean; setRef: (node: HTMLElement | null) => void }) {
  return (
    <article className={`result-card ${active ? "active" : ""}`} ref={setRef} data-offer-id={offer.offerId} aria-label={`${offer.title} from ${offer.seller.name}`}>
      <div className="product-image-wrap">
        <img
          src={offer.imageUrl || "/product-placeholder.svg"}
          alt={offer.title}
          className="product-image"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(event) => {
            const img = event.currentTarget;
            if (img.src.endsWith("/product-placeholder.svg")) return;
            img.src = "/product-placeholder.svg";
          }}
        />
      </div>
      <div className="product-copy">
        <div className="product-source">
          <span>{offer.source === "shopify_ucp" ? "Shopify" : offer.source === "google_shopping" ? "Google Shopping" : "Online store"}</span>
          <span>{offer.matchScore}% match</span>
        </div>
        <h2>{offer.title}</h2>
        <p className="match-reason">{offer.matchReason}</p>
        {offer.accuracyVerdict && (
          <div className={`accuracy-tag ${offer.accuracyVerdict}`}>
            <ShieldCheck weight="fill" />
            <span>
              <strong>{offer.accuracyScore}% spec match</strong>
              {offer.accuracyNote ? ` · ${offer.accuracyNote}` : ""}
            </span>
          </div>
        )}
        <div className="product-meta">
          <div><span>Price</span><strong>{money(offer.price.amountMinor, offer.price.currency)}</strong></div>
          <div><span>Seller</span><strong>{offer.seller.name}</strong></div>
          <div><span>Delivery</span><strong>{offer.shippingEstimate}</strong></div>
        </div>
        <div className="product-footer">
          <span>{active ? "Current choice" : "Swipe to focus"}</span>
          {offer.rating > 0 ? <span>{offer.rating.toFixed(1)} rating</span> : <span>Live offer</span>}
        </div>
      </div>
    </article>
  );
}

function ResultsView({
  offers,
  activeOffer,
  intent,
  sources,
  command,
  setCommand,
  onCommand,
  onNewSearch,
  onAccount,
  recording,
  transcribing,
  onDictate,
  setOfferRef,
  onPrevious,
  onNext,
  purchase,
  paymentLabel,
  confirmPurchase,
  dismissPurchase,
  chat,
  asking,
}: {
  offers: RankedOffer[];
  activeOffer: RankedOffer | null;
  intent: ShoppingIntent | null;
  sources: SearchSources | null;
  command: string;
  setCommand: (value: string) => void;
  onCommand: () => void;
  onNewSearch: () => void;
  onAccount: () => void;
  recording: boolean;
  transcribing: boolean;
  onDictate: () => void;
  setOfferRef: (offerId: string, node: HTMLElement | null) => void;
  onPrevious: () => void;
  onNext: () => void;
  purchase: PurchaseState;
  paymentLabel?: string;
  confirmPurchase: () => void;
  dismissPurchase: () => void;
  chat: ChatMessage[];
  asking: boolean;
}) {
  const [previewMode, setPreviewMode] = useState<"dock" | "full" | "hidden">("dock");
  return (
    <main className="results-shell">
      <header className="results-header">
        <Brand />
        <button className="new-search-button" onClick={onNewSearch}><MagnifyingGlass />New search</button>
        <button className="account-button" onClick={onAccount} aria-label="Open account"><User weight="bold" /></button>
      </header>
      <section className="results-intro">
        <div><h1>Five best matches</h1><p>{intent?.summary}</p></div>
        <div className="source-summary">
          <span>{(sources?.onlineAgent ?? 0) + (sources?.googleShopping ?? 0)} web offers</span>
          {(sources?.pepper ?? 0) > 0 && <span>{sources?.pepper} deal-site discounts</span>}
          <span>Multi-agent ranked</span>
          <span>Accuracy audited</span>
        </div>
      </section>
      {offers.length > 0 ? (
        <>
          <section className="results-track" aria-label="Product offers">
            {offers.map((offer) => (
              <OfferCard
                key={offer.offerId}
                offer={offer}
                active={offer.offerId === activeOffer?.offerId}
                setRef={(node) => setOfferRef(offer.offerId, node)}
              />
            ))}
          </section>
          <div className="carousel-controls" aria-label="Offer navigation">
            <button onClick={onPrevious} aria-label="Previous offer"><ArrowLeft weight="bold" /></button>
            <span>{activeOffer ? `${activeOffer.rank} / ${offers.length}` : `1 / ${offers.length}`}</span>
            <button onClick={onNext} aria-label="Next offer"><ArrowRight weight="bold" /></button>
          </div>
        </>
      ) : (
        <section className="empty-results"><ShoppingBagOpen weight="duotone" /><h2>No verified offers</h2><p>Try a broader product description or remove one constraint.</p><button className="primary-button" onClick={onNewSearch}>Try again</button></section>
      )}
      <div className="floating-command">
        {(chat.length > 0 || asking) && (
          <div className="chat-thread" aria-live="polite">
            {chat.map((message) => (
              <div key={message.id} className={`chat-bubble ${message.role}`}>
                {message.role === "user" && message.offerTitle && <span className="chat-bubble-tag">{message.offerTitle}</span>}
                <span>{message.text}</span>
              </div>
            ))}
            {asking && (
              <div className="chat-bubble assistant typing" aria-label="Assistant is typing">
                <span /><span /><span />
              </div>
            )}
          </div>
        )}
        {activeOffer && (
          <div className="chat-context" aria-label={`Chatting about ${activeOffer.title}`}>
            <span className="chat-context-thumb" key={activeOffer.offerId}>
              <img
                src={activeOffer.imageUrl || "/product-placeholder.svg"}
                alt=""
                referrerPolicy="no-referrer"
                onError={(event) => {
                  const img = event.currentTarget;
                  if (!img.src.endsWith("/product-placeholder.svg")) img.src = "/product-placeholder.svg";
                }}
              />
              <span className="chat-context-badge"><ChatCircleDots weight="fill" /></span>
            </span>
            <span className="chat-context-label">Asking about <strong>{activeOffer.title}</strong></span>
          </div>
        )}
        <SearchComposer
          compact
          value={command}
          onChange={setCommand}
          onSubmit={onCommand}
          recording={recording}
          transcribing={transcribing}
          onDictate={onDictate}
        />
      </div>
      {purchase.kind !== "idle" && !(purchase.kind === "working" && purchase.live) && (
        <div className="purchase-backdrop" role="presentation">
          <section className={`purchase-sheet ${purchase.kind}`} role="dialog" aria-modal="true" aria-label="Purchase status">
            {purchase.kind !== "working" && <button className="close-sheet" onClick={dismissPurchase} aria-label="Close"><X weight="bold" /></button>}
            {purchase.kind === "confirm" && <>
              <span className="purchase-confirm"><ShieldCheck weight="duotone" /></span>
              <h2>Confirm this purchase</h2>
              <p>{purchase.offer.title}</p>
              <div className="purchase-contract">
                <span><small>Seller</small><strong>{purchase.offer.seller.name}</strong></span>
                <span><small>Item price</small><strong>{money(purchase.offer.price.amountMinor, purchase.offer.price.currency)}</strong></span>
                <span><small>Quantity</small><strong>1</strong></span>
                <span><small>{purchase.offer.source === "demo" ? "Payment" : "Checkout"}</small><strong>{purchase.offer.source === "demo" ? (paymentLabel ?? "No card connected") : purchase.offer.seller.domain}</strong></span>
              </div>
              <small>{purchase.offer.source === "demo"
                ? "Price, stock, and payment capability are refreshed after confirmation. No charge is created when delegated payment is unavailable."
                : "Boscart opens the store, fills your saved delivery details, and reaches the payment page. It stops before final payment for you to approve — no card is entered."}</small>
              <div className="purchase-actions">
                <button className="secondary-button" onClick={dismissPurchase}>Cancel</button>
                <button className="primary-button" onClick={confirmPurchase}>{purchase.offer.source === "demo" ? "Confirm autopay" : "Buy with agent"}</button>
              </div>
            </>}
            {purchase.kind === "working" && <><SpinnerGap className="purchase-spinner spin" /><h2>Securing this purchase</h2><p>{purchase.message}</p><div className="purchase-progress" aria-hidden="true"><span /></div></>}
            {purchase.kind === "done" && <><span className="purchase-success"><Check weight="bold" /></span><h2>Order confirmed</h2>{purchase.title && <p>{purchase.title}</p>}<p className="purchase-reference">Reference: {purchase.reference}</p><small>{purchase.mode === "stripe_test" ? "Stripe test payment and test fulfillment" : purchase.mode === "demo_simulated" ? "Simulated demo order — no card charged, nothing shipped" : purchase.mode === "browser_agent" ? "Checkout completed on the store by the browser agent" : "Provider-confirmed order"}</small><button className="primary-button purchase-newsearch" onClick={dismissPurchase}><MagnifyingGlass weight="bold" />Start a new search</button></>}
            {purchase.kind === "blocked" && <><span className="purchase-blocked"><WarningCircle weight="fill" /></span><h2>Autopay unavailable</h2><p>{purchase.message}</p><small>No payment was created.</small></>}
            {purchase.kind === "handoff" && <><span className="purchase-confirm"><ShieldCheck weight="duotone" /></span><h2>Checkout ready at {purchase.seller}</h2>{purchase.title && <p>{purchase.title}</p>}<small>{purchase.message}</small><small>The order is prepared up to the payment step — nothing was placed or paid. Approve the final payment to complete it.</small><div className="purchase-actions"><a className="secondary-button" href={purchase.productUrl} target="_blank" rel="noreferrer">Open store</a><button className="primary-button purchase-newsearch" onClick={dismissPurchase}><MagnifyingGlass weight="bold" />Start a new search</button></div></>}
          </section>
        </div>
      )}
      {purchase.kind === "working" && purchase.live && previewMode === "hidden" && (
        <button className="preview-launcher" onClick={() => setPreviewMode("dock")}><SpinnerGap className="spin" /><span>Show checkout</span></button>
      )}
      {purchase.kind === "working" && purchase.live && previewMode !== "hidden" && (
        <div className={`preview-dock ${previewMode === "full" ? "full" : ""}`} role="status" aria-live="polite">
          <div className="preview-dock-head">
            <SpinnerGap className="spin" />
            <strong>Agent checkout</strong>
            {previewMode === "full"
              ? <button className="preview-dock-btn" onClick={() => setPreviewMode("dock")} aria-label="Exit full screen"><ArrowsIn weight="bold" /></button>
              : <button className="preview-dock-btn" onClick={() => setPreviewMode("full")} aria-label="Full screen"><ArrowsOut weight="bold" /></button>}
            <button className="preview-dock-btn" onClick={() => setPreviewMode("hidden")} aria-label="Hide preview">–</button>
          </div>
          {purchase.frame
            ? <img className="preview-dock-img" src={purchase.frame} alt="Live checkout preview" />
            : <div className="preview-dock-loading"><SpinnerGap className="spin" /><span>Opening the store…</span></div>}
          <div className="preview-dock-caption">{purchase.message}</div>
        </div>
      )}
    </main>
  );
}

function AccountSheet({ account, onClose, onEdit, onConnectPayment, onSignOut }: { account: AccountSnapshot; onClose: () => void; onEdit: () => void; onConnectPayment: () => void; onSignOut: () => void }) {
  return (
    <div className="account-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="account-sheet" role="dialog" aria-modal="true" aria-label="Account">
        <header><h2>Your account</h2><button onClick={onClose} aria-label="Close account"><X weight="bold" /></button></header>
        <div className="account-section"><User weight="duotone" /><div><strong>{account.profile?.fullName ?? "No profile"}</strong><span>{account.profile?.email}</span></div></div>
        <div className="account-section"><MapPin weight="duotone" /><div><strong>{account.profile?.addressLine1 ?? "No address"}</strong><span>{account.profile ? `${account.profile.postalCode} ${account.profile.city}, ${account.profile.country}` : ""}</span></div></div>
        <div className="account-section"><CreditCard weight="duotone" /><div><strong>{account.payment.connected ? `${account.payment.brand ?? "Card"} ending ${account.payment.last4 ?? ""}` : "No payment method"}</strong><span>{account.payment.connected ? `${account.payment.funding ?? "card"} via Stripe` : "Connect a card to enable payment flows"}</span></div></div>
        <div className="account-capability"><ShieldCheck weight="fill" /><p>{account.capabilities.delegatedCheckout ? "Delegated checkout connected" : "Cross-merchant autopay needs Shop Pay or UCP delegation"}</p></div>
        {!account.payment.connected && <button className="primary-button account-connect" onClick={onConnectPayment}>Connect debit card</button>}
        <button className="secondary-button" onClick={onEdit}>Edit details</button>
        <button className="text-link account-signout" onClick={onSignOut}><SignOut weight="bold" />Sign out</button>
      </section>
    </div>
  );
}

export default function Home() {
  const [view, setView] = useState<View>("boot");
  const [account, setAccount] = useState<AccountSnapshot | null>(null);
  const [query, setQuery] = useState("");
  const [command, setCommand] = useState("");
  const [offers, setOffers] = useState<RankedOffer[]>([]);
  const [activeId, setActiveId] = useState("");
  const [intent, setIntent] = useState<ShoppingIntent | null>(null);
  const [sources, setSources] = useState<SearchSources | null>(null);
  const [stage, setStage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [recordingTarget, setRecordingTarget] = useState<"query" | "command" | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [purchase, setPurchase] = useState<PurchaseState>({ kind: "idle" });
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [asking, setAsking] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const stageTimersRef = useRef<number[]>([]);
  const offerNodesRef = useRef<Map<string, HTMLElement>>(new Map());

  const activeOffer = offers.find((offer) => offer.offerId === activeId) ?? offers[0] ?? null;

  const loadAccount = useCallback(async () => {
    const data = await jsonRequest<{ account: AccountSnapshot | null }>("/api/account");
    setAccount(data.account);
    return data.account;
  }, []);

  const routeFor = useCallback((next: AccountSnapshot | null): View => {
    if (!next) return "auth";
    const preview = window.sessionStorage.getItem("parcel-preview") === "true";
    if (!next.profile) return "details";
    if (!next.payment.connected && !preview) return "payment";
    return "home";
  }, []);

  useEffect(() => {
    void (async () => {
      try {
        const next = await loadAccount();
        const params = new URLSearchParams(window.location.search);
        const paymentStatus = params.get("payment");
        if (paymentStatus) window.history.replaceState({}, "", window.location.pathname);
        setView(routeFor(next));
        if (paymentStatus === "failed") setError("Stripe could not verify that card. Try again.");
        if (paymentStatus === "cancelled") setError("Card setup was cancelled.");
      } catch (caught) {
        setError(errorMessage(caught));
        setView("auth");
      }
    })();
  }, [loadAccount, routeFor]);

  const authenticate = async (mode: "login" | "signup", email: string, password: string) => {
    setBusy(true);
    setError("");
    try {
      const data = await jsonRequest<{ account: AccountSnapshot }>(`/api/auth/${mode}`, { email, password });
      setAccount(data.account);
      setView(routeFor(data.account));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setAccountOpen(false);
    try {
      await jsonRequest("/api/auth/logout", {});
    } catch {
      // Ignore: clear local state regardless.
    }
    window.sessionStorage.removeItem("parcel-preview");
    setAccount(null);
    setOffers([]);
    setChat([]);
    setQuery("");
    setCommand("");
    setError("");
    setView("auth");
  };

  useEffect(() => () => {
    stageTimersRef.current.forEach(window.clearTimeout);
    recorderRef.current?.state === "recording" && recorderRef.current.stop();
    streamRef.current?.getTracks().forEach((track) => track.stop());
  }, []);

  useEffect(() => {
    if (view !== "results" || offers.length === 0) return;
    const root = document.querySelector<HTMLElement>(".results-track");
    if (!root) return;
    const mobile = window.matchMedia("(max-width: 720px)").matches;
    const observer = new IntersectionObserver((entries) => {
      const centered = entries.find((entry) => entry.isIntersecting);
      const id = centered?.target.getAttribute("data-offer-id");
      if (id) setActiveId(id);
    }, {
      root,
      rootMargin: mobile ? "-47% 0px -47% 0px" : "0px -47% 0px -47%",
      threshold: 0,
    });
    offerNodesRef.current.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [offers, view]);

  const saveProfile = async (profile: BuyerProfile) => {
    setBusy(true);
    setError("");
    try {
      const data = await jsonRequest<{ account: AccountSnapshot }>("/api/account", { profile });
      setAccount(data.account);
      setView(data.account.payment.connected ? "home" : "payment");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  const connectPayment = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await jsonRequest<{ url: string }>("/api/payment/setup", {});
      window.location.assign(data.url);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  };

  const previewApp = () => {
    window.sessionStorage.setItem("parcel-preview", "true");
    setView("home");
  };

  const clearStageTimers = () => {
    stageTimersRef.current.forEach(window.clearTimeout);
    stageTimersRef.current = [];
  };

  const runSearch = async (requestedQuery: string) => {
    const text = requestedQuery.trim();
    if (!text) return;
    setError("");
    setChat([]);
    setView("searching");
    setStage(0);
    clearStageTimers();
    stageTimersRef.current = [
      window.setTimeout(() => setStage(1), 900),
      window.setTimeout(() => setStage(2), 9000),
      window.setTimeout(() => setStage(3), 13500),
    ];
    try {
      const data = await jsonRequest<{
        offers: RankedOffer[];
        intent: ShoppingIntent;
        sources: SearchSources;
        warning?: string;
      }>("/api/discovery/search", { query: text, country: account?.profile?.country ?? "PL" });
      clearStageTimers();
      setStage(3);
      setOffers(data.offers);
      setIntent(data.intent);
      setSources(data.sources);
      setActiveId(data.offers[0]?.offerId ?? "");
      setCommand("");
      setView("results");
      if (data.warning) setError(data.warning);
    } catch (caught) {
      clearStageTimers();
      setError(errorMessage(caught));
      setOffers([]);
      setIntent({ searchQuery: text, summary: text, maxPriceMinor: null, currency: "PLN", priorities: [] });
      setSources(null);
      setView("results");
    }
  };

  const finishRecording = async (target: "query" | "command", blob: Blob) => {
    setTranscribing(true);
    setError("");
    try {
      const form = new FormData();
      form.append("audio", new File([blob], "dictation.webm", { type: blob.type || "audio/webm" }));
      const response = await fetch("/api/transcribe", { method: "POST", body: form });
      const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Could not transcribe recording");
      if (target === "query") setQuery(data.text ?? "");
      else setCommand(data.text ?? "");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setTranscribing(false);
    }
  };

  const toggleDictation = async (target: "query" | "command") => {
    if (recordingTarget) {
      recorderRef.current?.stop();
      return;
    }
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      streamRef.current = stream;
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => { if (event.data.size > 0) chunksRef.current.push(event.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        stream.getTracks().forEach((track) => track.stop());
        recorderRef.current = null;
        streamRef.current = null;
        setRecordingTarget(null);
        void finishRecording(target, blob);
      };
      recorder.start();
      setRecordingTarget(target);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  };

  const moveOffer = (direction: -1 | 1) => {
    if (!activeOffer) return;
    const index = offers.findIndex((offer) => offer.offerId === activeOffer.offerId);
    const next = offers[Math.max(0, Math.min(offers.length - 1, index + direction))];
    const node = next ? offerNodesRef.current.get(next.offerId) : null;
    node?.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
    if (next) setActiveId(next.offerId);
  };

  const executeCommand = async () => {
    const text = command.trim();
    if (!text || !activeOffer) return;
    const normalized = text.toLowerCase();
    if (normalized === "next" || normalized === "show next" || normalized === "next one") {
      moveOffer(1);
      setCommand("");
      return;
    }
    if (normalized === "previous" || normalized === "show previous" || normalized === "previous one") {
      moveOffer(-1);
      setCommand("");
      return;
    }
    if (!isPurchaseCommand(text)) {
      const searchPrefix = /^(search|find|look up|browse)\b[:\s]*/i;
      if (searchPrefix.test(text)) {
        const cleaned = text.replace(searchPrefix, "").replace(/^(for|me)\b\s*/i, "").trim() || text;
        setQuery(cleaned);
        await runSearch(cleaned);
        return;
      }
      await askAboutOffer(text);
      return;
    }

    setPurchase({ kind: "confirm", offer: activeOffer, command: text });
    setCommand("");
  };

  const askAboutOffer = async (question: string) => {
    if (!activeOffer) return;
    setCommand("");
    setChat((prev) => [...prev, { id: crypto.randomUUID(), role: "user", text: question, offerTitle: activeOffer.title }]);
    setAsking(true);
    try {
      const data = await jsonRequest<{ answer: string }>("/api/products/ask", { question, offer: activeOffer });
      setChat((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", text: data.answer }]);
    } catch (caught) {
      setChat((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", text: errorMessage(caught) }]);
    } finally {
      setAsking(false);
    }
  };

  const confirmPurchase = async () => {
    if (purchase.kind !== "confirm") return;
    const { offer, command: approvedCommand } = purchase;
    // The user approved the buy. For any real store offer, run the Camoufox
    // browser agent (agent-harness/) on the selected item's own store page and
    // check out with the user's saved details. Only the app's own demo inventory
    // (placeholder example.com URLs) uses the Stripe-test API path below.
    if (offer.source !== "demo") {
      await runBrowserCheckout(offer);
      return;
    }
    // Stage the working animation so the checkout visibly progresses before the
    // confirmation lands, even when the (demo) backend resolves instantly.
    const steps = [
      "Refreshing price, stock, and delivery",
      "Authorizing your card with Stripe",
      "Placing your order with the merchant",
      "Confirming fulfillment",
    ];
    const stepDelay = 850;
    setPurchase({ kind: "working", message: steps[0] });
    const timers = steps.slice(1).map((message, index) =>
      window.setTimeout(() => {
        setPurchase((prev) => (prev.kind === "working" ? { kind: "working", message } : prev));
      }, (index + 1) * stepDelay),
    );
    const minAnimation = new Promise<void>((resolve) => window.setTimeout(resolve, steps.length * stepDelay));
    try {
      const request = jsonRequest<{ status: string; mode: string; orderReference: string }>("/api/purchase/autonomous", {
        productId: offer.productId,
        variantId: offer.variantId,
        source: offer.source,
        selected: offer.selectedOptions,
        quantity: 1,
        country: account?.profile?.country ?? "PL",
        command: approvedCommand,
      });
      // On success, hold for the full animation; on failure, reject early.
      const [result] = await Promise.all([request, minAnimation]);
      timers.forEach(window.clearTimeout);
      setPurchase({ kind: "done", reference: result.orderReference, mode: result.mode, title: offer.title });
    } catch (caught) {
      timers.forEach(window.clearTimeout);
      const withCode = caught as Error & { code?: string };
      setPurchase({ kind: "blocked", message: errorMessage(caught), code: withCode.code });
    }
  };

  // Automatic checkout on the merchant's own site via the Python browser agent.
  const runBrowserCheckout = async (offer: RankedOffer) => {
    const runId = crypto.randomUUID();
    const stages = [
      `Opening ${offer.seller.name}`,
      "Adding the item to the cart",
      "Filling your delivery details",
      "Reaching the payment page",
    ];
    setPurchase({ kind: "working", message: stages[0], live: true });
    const timers = stages.slice(1).map((message, index) =>
      window.setTimeout(() => {
        setPurchase((prev) => (prev.kind === "working" ? { ...prev, message } : prev));
      }, (index + 1) * 8000),
    );
    // Live preview: poll the per-step screenshots the harness writes to runs/<runId>.
    const poll = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/purchase/browser-agent/frames?id=${runId}`);
        if (!res.ok) return;
        const data = (await res.json()) as { frame?: string | null };
        if (data.frame) setPurchase((prev) => (prev.kind === "working" ? { ...prev, frame: data.frame! } : prev));
      } catch {
        /* ignore poll errors */
      }
    }, 350);
    const stop = () => {
      timers.forEach(window.clearTimeout);
      window.clearInterval(poll);
    };
    try {
      const result = await jsonRequest<{
        status: string;
        outcome: string;
        reachedCheckout: boolean;
        reason: string;
        productUrl: string;
        artifactsDir: string | null;
      }>("/api/purchase/browser-agent", {
        url: offer.productUrl,
        productId: offer.productId,
        title: offer.title,
        runId,
        maxSteps: 40,
        timeoutMs: 240000,
      });
      stop();
      // stop_before_pay is on, so the agent NEVER places the order — reaching the
      // review/pay page means the order is *prepared*, not purchased. Report that
      // honestly as "checkout ready", not "order confirmed".
      if (result.reachedCheckout) {
        setPurchase({ kind: "handoff", title: offer.title, seller: offer.seller.name, message: result.reason, productUrl: result.productUrl });
      } else {
        setPurchase({ kind: "blocked", message: result.reason || "The browser agent could not complete checkout.", code: result.outcome });
      }
    } catch (caught) {
      stop();
      const withCode = caught as Error & { code?: string };
      setPurchase({ kind: "blocked", message: errorMessage(caught), code: withCode.code });
    }
  };

  const setOfferRef = (offerId: string, node: HTMLElement | null) => {
    if (node) offerNodesRef.current.set(offerId, node);
    else offerNodesRef.current.delete(offerId);
  };

  if (view === "boot") {
    return <main className="boot-screen"><Brand /><SpinnerGap className="spin" /><span>Preparing your account</span></main>;
  }

  if (view === "auth" || !account) {
    return <AuthView busy={busy} error={error} onSubmit={(mode, email, password) => void authenticate(mode, email, password)} />;
  }

  return (
    <>
      {view === "details" && <DetailsOnboarding initial={account.profile ?? blankProfile} busy={busy} error={error} onSubmit={(profile) => void saveProfile(profile)} />}
      {view === "payment" && <PaymentOnboarding account={account} busy={busy} error={error} onBack={() => setView("details")} onConnect={() => void connectPayment()} onPreview={previewApp} />}
      {view === "home" && <HomeView account={account} query={query} setQuery={setQuery} onSearch={() => void runSearch(query)} recording={recordingTarget === "query"} transcribing={transcribing} onDictate={() => void toggleDictation("query")} onAccount={() => setAccountOpen(true)} />}
      {view === "searching" && <SearchingView stage={stage} query={query} />}
      {view === "results" && <ResultsView offers={offers} activeOffer={activeOffer} intent={intent} sources={sources} command={command} setCommand={setCommand} onCommand={() => void executeCommand()} onNewSearch={() => setView("home")} onAccount={() => setAccountOpen(true)} recording={recordingTarget === "command"} transcribing={transcribing} onDictate={() => void toggleDictation("command")} setOfferRef={setOfferRef} onPrevious={() => moveOffer(-1)} onNext={() => moveOffer(1)} purchase={purchase} paymentLabel={account?.payment.connected ? `${account.payment.brand ?? "Card"} •••• ${account.payment.last4 ?? "••••"}` : undefined} confirmPurchase={() => void confirmPurchase()} dismissPurchase={() => {
        const wasDone = purchase.kind === "done" || purchase.kind === "handoff";
        setPurchase({ kind: "idle" });
        if (wasDone) { setChat([]); setCommand(""); setView("home"); }
      }} chat={chat} asking={asking} />}
      {error && ["home", "results"].includes(view) && <div className="global-error" role="status"><WarningCircle weight="fill" /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error"><X weight="bold" /></button></div>}
      {accountOpen && <AccountSheet account={account} onClose={() => setAccountOpen(false)} onConnectPayment={() => { setAccountOpen(false); setView("payment"); }} onEdit={() => { setAccountOpen(false); setView("details"); }} onSignOut={() => void signOut()} />}
    </>
  );
}
