"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowSquareOut,
  ArrowUp,
  ArrowsIn,
  ArrowsOut,
  ChatCircleDots,
  Check,
  CreditCard,
  ImageSquare,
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
  User,
  Waveform,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { useVoiceAgent, VoiceOverlay } from "./voice";
import { isPurchaseIntent } from "@/lib/purchase-intent";
import type {
  AccountSnapshot,
  BuyerProfile,
  CandidateSite,
  ClarifyAnswer,
  ClarifyQuestion,
  RankedOffer,
  SearchEvent,
  SearchSources,
  ShoppingIntent,
} from "@/lib/types";

type View = "boot" | "auth" | "details" | "payment" | "home" | "searching" | "results";
type StageStatus = "pending" | "active" | "done";
type StageLive = { status: StageStatus; detail?: string };
type PurchaseState =
  | { kind: "idle" }
  | { kind: "confirm"; offer: RankedOffer; command: string }
  | { kind: "confirm_link"; url: string; host: string }
  | { kind: "working"; message: string; frame?: string; live?: boolean; milestone?: string; reached?: string[]; cacheHits?: number; tokens?: number; cost?: number }
  | { kind: "done"; reference: string; mode: string; title?: string }
  | { kind: "handoff"; title: string; seller: string; message: string; productUrl: string }
  | { kind: "blocked"; message: string; code?: string };

type ChatSource = { title: string; url: string };
type ChatMessage = { id: string; role: "user" | "assistant"; text: string; offerTitle?: string; sources?: ChatSource[] };
type ReferenceImage = { dataUrl: string; name: string };
type HarnessCardInput = { cardNumber: string; expMonth: string; expYear: string; cvc: string; nameOnCard: string };
type HarnessCardSummary = { connected: boolean; last4?: string; expMonth?: string; expYear?: string; nameOnCard?: string };

const REFERENCE_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_REFERENCE_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REFERENCE_IMAGE_DIMENSION = 1280;

async function prepareReferenceImage(file: File): Promise<ReferenceImage> {
  if (!REFERENCE_IMAGE_TYPES.has(file.type)) {
    throw new Error("Use a JPG, PNG, or WebP reference image.");
  }
  if (file.size > MAX_REFERENCE_IMAGE_BYTES) {
    throw new Error("Reference image must be 8 MB or smaller.");
  }

  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.readAsDataURL(file);
  });

  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const element = new window.Image();
    element.onload = () => resolve(element);
    element.onerror = () => reject(new Error("Could not decode that image."));
    element.src = source;
  });

  const scale = Math.min(1, MAX_REFERENCE_IMAGE_DIMENSION / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare that image.");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);

  const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
  if (dataUrl.length > 5_000_000) {
    throw new Error("Prepared image is still too large. Try a smaller image.");
  }
  return { dataUrl, name: file.name };
}

// Default checkout preferences handed to the browser agent's planner. Forces an
// online payment method and blocks cash-on-delivery — otherwise the site
// playbooks pick "za pobraniem" / "płatność przy odbiorze" as their no-card
// default. The planner honors these when a page offers a choice.
const CHECKOUT_PREFS: Record<string, string> = {
  payment:
    "Prefer an online payment method: BLIK, card (Karta płatnicza), or fast bank transfer (Przelewy24 / tpay / Szybki przelew / Przelew tradycyjny). NEVER choose cash on delivery — do not pick 'za pobraniem', 'płatność przy odbiorze', 'płatność przy odbiorze kurierowi', or any pay-on-delivery option.",
  delivery: "Courier to the delivery address (Kurier / Dostawa na adres). Avoid pickup-point and parcel-locker pickers.",
};
const CARD_CHECKOUT_PREFS: Record<string, string> = {
  ...CHECKOUT_PREFS,
  payment: "Use card payment (Karta płatnicza) and fill the available card fields from the vault. Never choose cash on delivery.",
};

// Pull the first http(s) link out of a chat message so a pasted product URL can
// be handed straight to the browser agent instead of the product-Q&A path.
function extractProductUrl(text: string): string | null {
  const match = text.match(/https?:\/\/[^\s<>"']+/i);
  if (!match) return null;
  try {
    const url = new URL(match[0]);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

// Checkout milestones shown as a live checklist in the agent preview dock.
const CHECKOUT_STEPS = [
  { key: "cart", label: "Cart" },
  { key: "address", label: "Address" },
  { key: "delivery", label: "Delivery" },
  { key: "payment", label: "Payment" },
  { key: "review", label: "Review" },
];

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
const blankHarnessCard: HarnessCardInput = {
  cardNumber: "",
  expMonth: "",
  expYear: "",
  cvc: "",
  nameOnCard: "",
};

// The pipeline the buyer sees animate, in order. Stage ids match the events the
// streaming discovery endpoint emits.
const PIPELINE: Array<{ id: string; label: string; agent: string }> = [
  { id: "understand", label: "Understanding your request", agent: "Intent agent" },
  { id: "clarify", label: "Checking for missing details", agent: "Clarifier agent" },
  { id: "research", label: "Researching the best exact models", agent: "Product researcher" },
  { id: "scan", label: "Finding the best prices across stores", agent: "Offer search" },
  { id: "rank", label: "Organizing the strongest picks", agent: "Local ranking" },
];

function money(amountMinor: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-PL", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amountMinor / 100);
  } catch {
    return `${(amountMinor / 100).toFixed(2)} ${currency || "USD"}`;
  }
}

function offerImageSource(imageUrl: string | undefined, productUrl: string) {
  const direct = imageUrl?.startsWith("https://") ? imageUrl : "";
  if (productUrl.startsWith("https://")) {
    const params = new URLSearchParams({ page: productUrl });
    if (direct) params.set("src", direct);
    return `/api/images/offer?${params.toString()}`;
  }
  return direct || imageUrl || "/product-placeholder.svg";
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

function Brand() {
  return (
    <div className="brand" aria-label="Boscart home">
      <span className="brand-glyph"><img src="/cart-logo-transparent.png" alt="" /></span>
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
      <BrandAside headline={<>Tell it what to&nbsp;buy.<br />It finds the best&nbsp;matches.</>} sub="Boscart searches the whole web, matches offers to your needs, and prepares checkout." />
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
  onSubmit: (profile: BuyerProfile, card: HarnessCardInput) => void;
}) {
  const [profile, setProfile] = useState(initial);
  const [card, setCard] = useState<HarnessCardInput>({ ...blankHarnessCard, nameOnCard: initial.fullName });
  const update = (key: keyof BuyerProfile, value: string) => {
    setProfile((current) => ({ ...current, [key]: value }));
  };
  const updateCard = (key: keyof HarnessCardInput, value: string) => {
    setCard((current) => ({ ...current, [key]: value }));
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
        <form className="details-form" onSubmit={(event) => { event.preventDefault(); onSubmit(profile, card); }}>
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
          <section className="harness-card-fields full-field">
            <div className="harness-card-heading">
              <span className="payment-icon"><CreditCard weight="duotone" /></span>
              <span><strong>Checkout agent card</strong><small>Optional. Saved locally in the gitignored harness vault for this MVP.</small></span>
            </div>
            <div className="harness-card-grid">
              <label className="field full-field">
                <span>Card number</span>
                <input inputMode="numeric" autoComplete="cc-number" value={card.cardNumber} onChange={(event) => updateCard("cardNumber", event.target.value)} placeholder="1234 5678 9012 3456" />
              </label>
              <label className="field">
                <span>Expiry month</span>
                <input inputMode="numeric" autoComplete="cc-exp-month" value={card.expMonth} onChange={(event) => updateCard("expMonth", event.target.value)} placeholder="MM" maxLength={2} />
              </label>
              <label className="field">
                <span>Expiry year</span>
                <input inputMode="numeric" autoComplete="cc-exp-year" value={card.expYear} onChange={(event) => updateCard("expYear", event.target.value)} placeholder="YYYY" maxLength={4} />
              </label>
              <label className="field">
                <span>CVC</span>
                <input type="password" inputMode="numeric" autoComplete="cc-csc" value={card.cvc} onChange={(event) => updateCard("cvc", event.target.value)} placeholder="123" maxLength={4} />
              </label>
              <label className="field">
                <span>Name on card</span>
                <input autoComplete="cc-name" value={card.nameOnCard} onChange={(event) => updateCard("nameOnCard", event.target.value)} />
              </label>
            </div>
          </section>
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
  onVoice,
  voiceActive = false,
  compact = false,
  referenceImage,
  onReferenceImage,
  onReferenceImageError,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  recording: boolean;
  transcribing: boolean;
  onDictate: () => void;
  onVoice?: () => void;
  voiceActive?: boolean;
  compact?: boolean;
  referenceImage?: ReferenceImage | null;
  onReferenceImage?: (image: ReferenceImage | null) => void;
  onReferenceImageError?: (message: string) => void;
}) {
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = "auto";
    const maxHeight = compact ? 160 : 220;
    textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
  }, [compact, referenceImage, value]);

  return (
    <div className={`search-composer ${compact ? "compact" : ""}`}>
      <div className="composer-entry">
        {referenceImage && (
          <div className="reference-image" aria-label={`Reference image: ${referenceImage.name}`}>
            <img src={referenceImage.dataUrl} alt="Product reference" />
            <button type="button" onClick={() => onReferenceImage?.(null)} aria-label="Remove reference image"><X weight="bold" /></button>
          </div>
        )}
        <textarea
          ref={textareaRef}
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
          placeholder={compact ? "Ask, paste a product link, or say: buy this one" : referenceImage ? "What should be similar — style, color, shape, or exact model?" : "A quiet keyboard under 300 PLN, compact, available in Poland"}
        />
      </div>
      <div className="composer-controls">
        <div className="composer-controls-left">
          {onReferenceImage && (
            <>
              <input
                ref={imageInputRef}
                hidden
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (!file) return;
                  void prepareReferenceImage(file)
                    .then((prepared) => onReferenceImage(prepared))
                    .catch((caught) => onReferenceImageError?.(errorMessage(caught)));
                }}
              />
              <button
                className={`icon-action image-action ${referenceImage ? "active" : ""}`}
                type="button"
                onClick={() => imageInputRef.current?.click()}
                disabled={transcribing || recording}
                aria-label={referenceImage ? "Replace reference image" : "Add reference image"}
                title={referenceImage ? "Replace reference image" : "Add reference image"}
              >
                <ImageSquare weight={referenceImage ? "fill" : "bold"} />
              </button>
            </>
          )}
        </div>
        <div className="composer-controls-right">
          <DictationButton
            active={recording}
            disabled={transcribing || voiceActive}
            onClick={onDictate}
            label="Dictate request"
          />
          {onVoice && (
            <button
              className={`icon-action voice-launch ${voiceActive ? "active" : ""}`}
              type="button"
              onClick={onVoice}
              disabled={transcribing || recording}
              aria-pressed={voiceActive}
              aria-label={voiceActive ? "Stop voice agent" : "Start voice agent"}
            >
              <Waveform weight={voiceActive ? "fill" : "bold"} />
            </button>
          )}
          <button className="submit-action" type="button" onClick={onSubmit} disabled={(!value.trim() && !referenceImage) || transcribing} aria-label="Submit">
            {transcribing ? <SpinnerGap className="spin" /> : <ArrowUp weight="bold" />}
          </button>
        </div>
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
  onVoice,
  voiceActive,
  clarify,
  clarifyAnswers,
  onPickAnswer,
  onSubmitAnswers,
  onSkipClarify,
  referenceImage,
  onReferenceImage,
  onReferenceImageError,
}: {
  account: AccountSnapshot;
  query: string;
  setQuery: (value: string) => void;
  onSearch: () => void;
  recording: boolean;
  transcribing: boolean;
  onDictate: () => void;
  onAccount: () => void;
  onVoice: () => void;
  voiceActive: boolean;
  clarify: ClarifyQuestion[];
  clarifyAnswers: Record<string, string>;
  onPickAnswer: (question: string, answer: string) => void;
  onSubmitAnswers: () => void;
  onSkipClarify: () => void;
  referenceImage: ReferenceImage | null;
  onReferenceImage: (image: ReferenceImage | null) => void;
  onReferenceImageError: (message: string) => void;
}) {
  const clarifying = clarify.length > 0;
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const firstName = account.profile?.fullName?.trim().split(/\s+/)[0] || "there";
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
        <h1>{clarifying ? "Help me narrow it down" : `${greeting}, ${firstName}`}</h1>
        {clarifying && <p>Tap what fits, then search — or skip and I’ll use my best guess.</p>}
        {clarifying && (
          <ClarifyTiles
            questions={clarify}
            answers={clarifyAnswers}
            onPick={onPickAnswer}
            onSubmit={onSubmitAnswers}
            onSkip={onSkipClarify}
          />
        )}
        <SearchComposer
          value={query}
          onChange={setQuery}
          onSubmit={onSearch}
          recording={recording}
          transcribing={transcribing}
          onDictate={onDictate}
          onVoice={onVoice}
          voiceActive={voiceActive}
          referenceImage={referenceImage}
          onReferenceImage={onReferenceImage}
          onReferenceImageError={onReferenceImageError}
        />
      </section>
    </main>
  );
}

function SiteChip({ site, state }: { site: CandidateSite; state: "waiting" | "scanning" | "hit" | "empty" }) {
  return (
    <span className={`site-chip ${state}`} title={site.reason}>
      <span className="site-chip-dot" />
      <span className="site-chip-domain">{site.domain}</span>
      {state === "scanning" && <SpinnerGap className="spin" />}
      {state === "hit" && <Check weight="bold" />}
    </span>
  );
}

function SearchingView({
  query,
  understanding,
  stages,
  sites,
  matched,
}: {
  query: string;
  understanding: string;
  stages: Record<string, StageLive>;
  sites: CandidateSite[];
  matched: Record<string, number> | null;
}) {
  // Animate the site chips sweeping to "scanning" while the scan stage runs,
  // then resolve each to hit/empty once real match counts arrive.
  const [sweep, setSweep] = useState(0);
  const scanState = stages.scan?.status ?? "pending";
  useEffect(() => {
    if (scanState !== "active" || sites.length === 0) return;
    setSweep(0);
    const id = window.setInterval(() => setSweep((n) => Math.min(sites.length, n + 1)), 90);
    return () => window.clearInterval(id);
  }, [scanState, sites.length]);

  const chipState = (domain: string, index: number): "waiting" | "scanning" | "hit" | "empty" => {
    if (matched) return (matched[domain] ?? 0) > 0 ? "hit" : "empty";
    if (scanState !== "active") return "waiting";
    return index < sweep ? "scanning" : "waiting";
  };

  const completedStages = PIPELINE.filter((item) => stages[item.id]?.status === "done").length;
  const activeStage = PIPELINE.find((item) => stages[item.id]?.status === "active");

  return (
    <main className="searching-shell">
      <header className="app-header"><Brand /><span className="secure-label"><ShieldCheck />Protected search</span></header>
      <section className="searching-content">
        <div className="search-orbit"><MagnifyingGlass weight="bold" /><span /></div>
        <h1>Researching products and prices</h1>
        <p className="searching-query">{understanding || query}</p>
        <div className="pipeline-card">
          <div className="pipeline-head">
            <span className="pipeline-badge"><Sparkle weight="fill" />Search progress</span>
            <span className="pipeline-progress">{completedStages}/{PIPELINE.length}</span>
          </div>
          <div className="pipeline-now" aria-live="polite">
            <span className="pipeline-now-dot" />
            <span>{activeStage?.label ?? (completedStages === PIPELINE.length ? "Search complete" : "Preparing your search")}</span>
          </div>
          <div className="stage-list">
            {PIPELINE.map((item) => {
              const live = stages[item.id]?.status ?? "pending";
              return (
                <div className={`stage-item ${live === "done" ? "done" : live === "active" ? "active" : ""}`} key={item.id}>
                  <span className="stage-status">
                    {live === "done" ? <Check weight="bold" /> : live === "active" ? <SpinnerGap className="spin" /> : <span className="stage-pending-dot" />}
                  </span>
                  <div className="stage-body">
                    <div className="stage-head"><span className="stage-label">{item.label}</span><span className="stage-agent">{item.agent}</span></div>
                    {stages[item.id]?.detail && <span className="stage-substep">{stages[item.id]?.detail}</span>}
                    {item.id === "scan" && sites.length > 0 && (live === "active" || live === "done") && (
                      <div className="site-grid" aria-label="Candidate storefronts">
                        {sites.map((site, index) => (
                          <SiteChip key={`${site.domain}-${index}`} site={site} state={chipState(site.domain, index)} />
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>
    </main>
  );
}

function ClarifyTiles({
  questions,
  answers,
  onPick,
  onSubmit,
  onSkip,
}: {
  questions: ClarifyQuestion[];
  answers: Record<string, string>;
  onPick: (question: string, answer: string) => void;
  onSubmit: () => void;
  onSkip: () => void;
}) {
  const answeredCount = questions.filter((q) => answers[q.question]).length;
  return (
    <div className="clarify-tiles" aria-label="Clarifying questions">
      <div className="clarify-head">
        <span className="clarify-badge"><ChatCircleDots weight="fill" />A few quick questions</span>
        <span className="clarify-progress">{answeredCount}/{questions.length}</span>
      </div>
      <div className="clarify-grid">
        {questions.map((q, qi) => (
          <div className={`clarify-tile ${answers[q.question] ? "answered" : ""}`} key={`${q.id}-${qi}`}>
            <div className="clarify-question">{q.question}</div>
            {q.hint && <div className="clarify-hint">{q.hint}</div>}
            <div className="clarify-chips">
              {q.chips.map((chip, ci) => (
                <button
                  key={`${chip}-${ci}`}
                  type="button"
                  className={`clarify-chip ${answers[q.question] === chip ? "selected" : ""}`}
                  onClick={() => onPick(q.question, chip)}
                >
                  {chip}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="clarify-actions">
        <button className="text-link" type="button" onClick={onSkip}>Skip &amp; search anyway</button>
        <button className="primary-button clarify-submit" type="button" onClick={onSubmit} disabled={answeredCount === 0}>
          <MagnifyingGlass weight="bold" />Search with answers
        </button>
      </div>
    </div>
  );
}

function OfferCard({ offer, active, setRef }: { offer: RankedOffer; active: boolean; setRef: (node: HTMLElement | null) => void }) {
  const originalImage = offer.imageUrl || "/product-placeholder.svg";
  const imageSrc = offerImageSource(originalImage, offer.productUrl);
  return (
    <article className={`result-card ${active ? "active" : ""}`} ref={setRef} data-offer-id={offer.offerId} aria-label={`${offer.title} from ${offer.seller.name}`}>
      <div className="product-image-wrap">
        <img
          src={imageSrc}
          alt={offer.title}
          className="product-image"
          loading={active ? "eager" : "lazy"}
          fetchPriority={active ? "high" : "auto"}
          referrerPolicy="no-referrer"
          onError={(event) => {
            const img = event.currentTarget;
            if (img.src.endsWith("/product-placeholder.svg")) return;
            if (originalImage.startsWith("https://") && img.dataset.fallback !== "direct") {
              img.dataset.fallback = "direct";
              img.src = originalImage;
              return;
            }
            img.src = "/product-placeholder.svg";
          }}
        />
      </div>
      <div className="product-copy">
        <div className="product-source">
          <span>{offer.source === "shopify_ucp" ? "Shopify" : offer.source === "google_shopping" ? "Google Shopping" : offer.source === "ai_suggestion" ? "Researched pick" : "Online store"}</span>
          <span>{offer.matchScore}% match</span>
        </div>
        {offer.offerBadges && offer.offerBadges.length > 0 && (
          <div className="recommendation-badges">
            {offer.offerBadges.map((badge) => (
              <div className={`recommendation-badge ${badge}`} key={badge}>
                <Sparkle weight="fill" />
                <span>{badge === "cheapest" ? "Cheapest" : "Most recommended"}</span>
              </div>
            ))}
          </div>
        )}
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
          <div>
            <span>{offer.priceIsEstimate ? "Est. price" : "Price"}</span>
            <strong>{offer.price.amountMinor > 0 ? `${offer.priceIsEstimate ? "~" : ""}${money(offer.price.amountMinor, offer.price.currency)}` : "Price unavailable"}</strong>
          </div>
          <div><span>Seller</span><strong>{offer.seller.name}</strong></div>
          <div><span>Delivery</span><strong>{offer.shippingEstimate}</strong></div>
        </div>
        <a
          className="offer-link-button"
          href={offer.productUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Go to offer for ${offer.title} at ${offer.seller.name}`}
        >
          <span>Go to offer</span>
          <ArrowSquareOut weight="bold" />
        </a>
        <div className="product-footer">
          <span>{active ? "Current choice" : "Swipe to focus"}</span>
          {offer.rating > 0 ? <span>{offer.rating.toFixed(1)} rating</span> : <span>{offer.source === "ai_suggestion" ? "Research pick" : "Live offer"}</span>}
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
  onVoice,
  voiceAsking,
  voiceLine,
  voiceHeard,
  voiceStatus,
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
  onVoice: () => void;
  voiceAsking: boolean;
  voiceLine: string;
  voiceHeard: string;
  voiceStatus: string;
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
  const [carouselMoving, setCarouselMoving] = useState(false);
  const [chatHotZone, setChatHotZone] = useState(false);
  const carouselStopTimer = useRef<number | null>(null);
  const chatThreadRef = useRef<HTMLDivElement | null>(null);
  const markCarouselMoving = () => {
    setCarouselMoving(true);
    if (carouselStopTimer.current !== null) window.clearTimeout(carouselStopTimer.current);
    carouselStopTimer.current = window.setTimeout(() => setCarouselMoving(false), 320);
  };
  useEffect(() => () => {
    if (carouselStopTimer.current !== null) window.clearTimeout(carouselStopTimer.current);
  }, []);
  useEffect(() => {
    if (window.matchMedia("(pointer: coarse)").matches) {
      setChatHotZone(true);
      return;
    }
    const trackPointer = (event: PointerEvent) => {
      const overChat = event.target instanceof Element && Boolean(event.target.closest(".floating-command"));
      setChatHotZone(overChat || event.clientY >= window.innerHeight * 0.8);
    };
    const hideChat = () => setChatHotZone(false);
    window.addEventListener("pointermove", trackPointer, { passive: true });
    document.documentElement.addEventListener("mouseleave", hideChat);
    return () => {
      window.removeEventListener("pointermove", trackPointer);
      document.documentElement.removeEventListener("mouseleave", hideChat);
    };
  }, []);
  useEffect(() => {
    const thread = chatThreadRef.current;
    if (!thread) return;
    const frame = window.requestAnimationFrame(() => {
      thread.scrollTo({ top: thread.scrollHeight, behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [chat.length, asking]);
  const [previewMode, setPreviewMode] = useState<"dock" | "full" | "hidden">("dock");
  return (
    <main className="results-shell">
      <header className="results-header">
        <Brand />
        <button className="new-search-button" onClick={onNewSearch}><MagnifyingGlass />New search</button>
        <button className="account-button" onClick={onAccount} aria-label="Open account"><User weight="bold" /></button>
      </header>
      <section className="results-intro">
        <div><h1>Best {offers.length} matches</h1><p>{intent?.summary}</p></div>
        <div className="source-summary">
          <span>{(sources?.onlineAgent ?? 0) + (sources?.googleShopping ?? 0) > 0 ? `${(sources?.onlineAgent ?? 0) + (sources?.googleShopping ?? 0)} web offers` : `${sources?.suggestions ?? offers.length} researched picks`}</span>
          <span>Models researched</span>
          <span>Best-price ranked</span>
        </div>
      </section>
      {offers.length > 0 ? (
        <>
          <section className="results-track" aria-label="Product offers" onPointerDown={markCarouselMoving} onScroll={markCarouselMoving}>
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
      {!voiceAsking && !chatHotZone && !carouselMoving && (
        <div className="chat-reveal-hint" aria-hidden="true">
          <span>Move your cursor down to open chat</span>
          <span className="chat-reveal-arrow">↓</span>
        </div>
      )}
      <div className={`floating-command ${!voiceAsking && (carouselMoving || !chatHotZone) ? "chat-hidden" : ""}`}>
        {(chat.length > 0 || asking) && (
          <div className="chat-thread" ref={chatThreadRef} aria-live="polite">
            {chat.map((message) => (
              <div key={message.id} className={`chat-bubble ${message.role}`}>
                {message.role === "user" && message.offerTitle && <span className="chat-bubble-tag">{message.offerTitle}</span>}
                <span>{message.text}</span>
                {message.role === "assistant" && message.sources && message.sources.length > 0 && (
                  <span className="chat-sources">
                    {message.sources.map((source) => (
                      <a key={source.url} href={source.url} target="_blank" rel="noreferrer">{source.title}</a>
                    ))}
                  </span>
                )}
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
                src={offerImageSource(activeOffer.imageUrl, activeOffer.productUrl)}
                alt=""
                referrerPolicy="no-referrer"
                onError={(event) => {
                  const img = event.currentTarget;
                  if (img.src.endsWith("/product-placeholder.svg")) return;
                  if (activeOffer.imageUrl?.startsWith("https://") && img.dataset.fallback !== "direct") {
                    img.dataset.fallback = "direct";
                    img.src = activeOffer.imageUrl;
                    return;
                  }
                  img.src = "/product-placeholder.svg";
                }}
              />
              <span className="chat-context-badge"><ChatCircleDots weight="fill" /></span>
            </span>
            <span className="chat-context-label">Asking about <strong>{activeOffer.title}</strong></span>
          </div>
        )}
        {voiceAsking && (
          <div className="voice-ask-pill" aria-live="polite">
            <span className="voice-ask-orb">
              {voiceStatus === "thinking" ? <SpinnerGap className="spin" /> : voiceStatus === "listening" ? <Microphone weight="fill" /> : <Waveform weight="fill" />}
            </span>
            <span className="voice-ask-text">
              {voiceLine && <strong>{voiceLine}</strong>}
              {voiceHeard && <em>“{voiceHeard}”</em>}
              {!voiceLine && !voiceHeard && <strong>Voice assistant on</strong>}
            </span>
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
          onVoice={onVoice}
          voiceActive={voiceAsking}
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
                : "Boscart will use the card saved in the local harness vault and submit the merchant order. Clicking Pay with agent authorizes this purchase."}</small>
              <div className="purchase-actions">
                <button className="secondary-button" onClick={dismissPurchase}>Cancel</button>
                <button className="primary-button" onClick={confirmPurchase}>{purchase.offer.source === "demo" ? "Confirm autopay" : "Pay with agent"}</button>
              </div>
            </>}
            {purchase.kind === "confirm_link" && <>
              <span className="purchase-confirm"><ShieldCheck weight="duotone" /></span>
              <h2>Open this link?</h2>
              <p className="purchase-link">{purchase.url}</p>
              <div className="purchase-contract">
                <span><small>Store</small><strong>{purchase.host}</strong></span>
                <span><small>Checkout</small><strong>Browser agent</strong></span>
              </div>
              <small>Boscart opens this page, adds the product to the cart, fills your saved delivery details, and reaches the payment page. It stops before final payment for you to approve — no card is entered.</small>
              <div className="purchase-actions">
                <button className="secondary-button" onClick={dismissPurchase}>Cancel</button>
                <button className="primary-button" onClick={confirmPurchase}>Buy with agent</button>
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
          {Array.isArray(purchase.reached) && purchase.reached.length > 0 && (
            <div className="preview-steps">
              {CHECKOUT_STEPS.map((s) => {
                const done = purchase.reached!.includes(s.key);
                const cur = purchase.milestone === s.key;
                return <span key={s.key} className={`pstep ${cur ? "cur" : done ? "done" : ""}`}>{done && !cur ? "✓ " : ""}{s.label}</span>;
              })}
            </div>
          )}
          {typeof purchase.tokens === "number" && purchase.tokens > 0 && (
            <div className="preview-cache">
              {typeof purchase.cacheHits === "number" && purchase.cacheHits > 0 ? `⚡ ${purchase.cacheHits} cached · ` : ""}
              {(purchase.tokens / 1000).toFixed(1)}k tokens
              {typeof purchase.cost === "number" ? ` · ~$${purchase.cost.toFixed(3)}` : ""}
            </div>
          )}
        </div>
      )}
    </main>
  );
}

function AccountSheet({ account, onClose, onEdit, onConnectPayment, onSignOut }: { account: AccountSnapshot; onClose: () => void; onEdit: () => void; onConnectPayment: () => void; onSignOut: () => void }) {
  const [harnessCard, setHarnessCard] = useState<HarnessCardSummary | null>(null);
  const [editingCard, setEditingCard] = useState(false);
  const [card, setCard] = useState<HarnessCardInput>({
    ...blankHarnessCard,
    nameOnCard: account.profile?.fullName ?? "",
  });
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState("");
  const [cardSaved, setCardSaved] = useState(false);

  useEffect(() => {
    void jsonRequest<{ card: HarnessCardSummary }>("/api/payment/harness-card")
      .then((data) => setHarnessCard(data.card))
      .catch(() => setHarnessCard({ connected: false }));
  }, []);

  const updateCard = (key: keyof HarnessCardInput, value: string) => {
    setCard((current) => ({ ...current, [key]: value }));
    setCardError("");
    setCardSaved(false);
  };

  const saveHarnessCard = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCardBusy(true);
    setCardError("");
    setCardSaved(false);
    try {
      const data = await jsonRequest<{ card: HarnessCardSummary }>("/api/payment/harness-card", card);
      setHarnessCard(data.card);
      setCard({ ...blankHarnessCard, nameOnCard: data.card.nameOnCard ?? account.profile?.fullName ?? "" });
      setEditingCard(false);
      setCardSaved(true);
    } catch (caught) {
      setCardError(errorMessage(caught));
    } finally {
      setCardBusy(false);
    }
  };

  return (
    <div className="account-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="account-sheet" role="dialog" aria-modal="true" aria-label="Account">
        <header><h2>Your account</h2><button onClick={onClose} aria-label="Close account"><X weight="bold" /></button></header>
        <div className="account-section"><User weight="duotone" /><div><strong>{account.profile?.fullName ?? "No profile"}</strong><span>{account.profile?.email}</span></div></div>
        <div className="account-section"><MapPin weight="duotone" /><div><strong>{account.profile?.addressLine1 ?? "No address"}</strong><span>{account.profile ? `${account.profile.postalCode} ${account.profile.city}, ${account.profile.country}` : ""}</span></div></div>
        <div className="account-section"><CreditCard weight="duotone" /><div><strong>{account.payment.connected ? `${account.payment.brand ?? "Card"} ending ${account.payment.last4 ?? ""}` : "No payment method"}</strong><span>{account.payment.connected ? `${account.payment.funding ?? "card"} via Stripe` : "Connect a card to enable payment flows"}</span></div></div>
        <section className="account-harness-card" aria-labelledby="agent-card-title">
          <div className="account-harness-card-head">
            <div>
              <strong id="agent-card-title">Checkout agent card</strong>
              <span>
                {harnessCard === null
                  ? "Checking saved card…"
                  : harnessCard.connected
                    ? `Card ending ${harnessCard.last4} · expires ${harnessCard.expMonth}/${harnessCard.expYear}`
                    : "No card saved for agent checkout"}
              </span>
            </div>
            {harnessCard !== null && !editingCard && (
              <button className="quiet-button account-card-edit" type="button" onClick={() => { setEditingCard(true); setCardSaved(false); }}>
                {harnessCard.connected ? "Change" : "Add card"}
              </button>
            )}
          </div>
          {cardSaved && <div className="account-card-success" role="status"><Check weight="bold" />Card updated</div>}
          {editingCard && (
            <form className="account-card-form" onSubmit={(event) => void saveHarnessCard(event)}>
              <label className="field full-field">
                <span>Card number</span>
                <input inputMode="numeric" autoComplete="cc-number" value={card.cardNumber} onChange={(event) => updateCard("cardNumber", event.target.value)} placeholder="1234 5678 9012 3456" required />
              </label>
              <label className="field">
                <span>Expiry month</span>
                <input inputMode="numeric" autoComplete="cc-exp-month" value={card.expMonth} onChange={(event) => updateCard("expMonth", event.target.value)} placeholder="MM" maxLength={2} required />
              </label>
              <label className="field">
                <span>Expiry year</span>
                <input inputMode="numeric" autoComplete="cc-exp-year" value={card.expYear} onChange={(event) => updateCard("expYear", event.target.value)} placeholder="YYYY" maxLength={4} required />
              </label>
              <label className="field">
                <span>CVC</span>
                <input type="password" inputMode="numeric" autoComplete="cc-csc" value={card.cvc} onChange={(event) => updateCard("cvc", event.target.value)} placeholder="123" maxLength={4} required />
              </label>
              <label className="field">
                <span>Name on card</span>
                <input autoComplete="cc-name" value={card.nameOnCard} onChange={(event) => updateCard("nameOnCard", event.target.value)} required />
              </label>
              {cardError && <div className="form-error account-card-error" role="alert"><WarningCircle />{cardError}</div>}
              <div className="account-card-actions full-field">
                <button className="quiet-button" type="button" onClick={() => { setEditingCard(false); setCardError(""); }} disabled={cardBusy}>Cancel</button>
                <button className="primary-button" type="submit" disabled={cardBusy}>
                  {cardBusy ? <SpinnerGap className="spin" /> : <CreditCard weight="bold" />}
                  Save card
                </button>
              </div>
            </form>
          )}
          <small>Stored locally for this MVP. Enter all details again when replacing the card.</small>
        </section>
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
  const [stageState, setStageState] = useState<Record<string, StageLive>>({});
  const [understanding, setUnderstanding] = useState("");
  const [sites, setSites] = useState<CandidateSite[]>([]);
  const [matched, setMatched] = useState<Record<string, number> | null>(null);
  const [clarify, setClarify] = useState<ClarifyQuestion[]>([]);
  const [clarifyAnswers, setClarifyAnswers] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accountOpen, setAccountOpen] = useState(false);
  const [recordingTarget, setRecordingTarget] = useState<"query" | "command" | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const [purchase, setPurchase] = useState<PurchaseState>({ kind: "idle" });
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [asking, setAsking] = useState(false);
  const [referenceImage, setReferenceImage] = useState<ReferenceImage | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const offerNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const offersContextRef = useRef<RankedOffer[]>([]);
  const activeOfferIdRef = useRef("");

  const activeOffer = offers.find((offer) => offer.offerId === activeId) ?? offers[0] ?? null;

  useEffect(() => {
    offersContextRef.current = offers;
    activeOfferIdRef.current = activeOffer?.offerId ?? "";
  }, [activeOffer?.offerId, offers]);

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

  const saveProfile = async (profile: BuyerProfile, card: HarnessCardInput) => {
    setBusy(true);
    setError("");
    try {
      const data = await jsonRequest<{ account: AccountSnapshot }>("/api/account", { profile });
      if (card.cardNumber.trim()) {
        await jsonRequest("/api/payment/harness-card", card);
      }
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

  const runSearch = async (
    requestedQuery: string,
    answers: ClarifyAnswer[] = [],
    image: ReferenceImage | null = null,
  ): Promise<RankedOffer[]> => {
    const text = requestedQuery.trim() || (image ? "Find products like this reference image" : "");
    if (!text) return [];
    setError("");
    setChat([]);
    setClarify([]);
    setOffers([]);
    setIntent(null);
    setSources(null);
    setActiveId("");
    setStageState({});
    setSites([]);
    setMatched(null);
    setUnderstanding("");
    setView("searching");

    let gotClarify = false;
    let gotOffers = false;
    let pipelineError = "";
    let gotDone = false;
    let finalOffers: RankedOffer[] = [];

    const handle = (event: SearchEvent) => {
      switch (event.type) {
        case "stage":
          setStageState((prev) => ({ ...prev, [event.id]: { status: event.status, detail: event.detail ?? prev[event.id]?.detail } }));
          break;
        case "reframe":
          setUnderstanding(event.refined.understanding);
          setIntent(event.refined);
          break;
        case "clarify":
          gotClarify = true;
          setClarify(event.questions);
          setClarifyAnswers({});
          break;
        case "sites":
          setSites(event.sites);
          break;
        case "matches":
          setMatched(event.matched);
          break;
        case "offers":
          gotOffers = true;
          finalOffers = event.offers;
          setOffers(event.offers);
          setIntent(event.intent);
          setSources(event.sources);
          setActiveId(event.offers[0]?.offerId ?? "");
          break;
        case "warning":
          setError(event.message);
          break;
        case "error":
          pipelineError = event.message;
          setError(event.message);
          break;
        case "done":
          gotDone = true;
          break;
        default:
          break;
      }
    };

    try {
      const response = await fetch("/api/discovery/search", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          query: text,
          country: account?.profile?.country ?? "PL",
          answers,
          referenceImage: image?.dataUrl,
        }),
      });
      if (!response.ok || !response.body) {
        const data = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `Search failed (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) handle(JSON.parse(line) as SearchEvent);
        }
      }
      const trailing = `${buffer}${decoder.decode()}`.trim();
      if (trailing) handle(JSON.parse(trailing) as SearchEvent);
      if (!gotDone) throw new Error("Search stream ended before completion. Please try again.");

      await loadAccount().catch(() => null);

      if (gotClarify) {
        // Vague request — bounce back to the search bar with the question tiles.
        setCommand("");
        setView("home");
      } else {
        setReferenceImage(null);
        setCommand("");
        setView("results");
        if (!gotOffers && !pipelineError) setError("No verified offers found. Try broader wording.");
      }
      return finalOffers;
    } catch (caught) {
      setError(errorMessage(caught));
      if (gotClarify) {
        setView("home");
      } else {
        setOffers([]);
        setIntent({ searchQuery: text, summary: text, maxPriceMinor: null, currency: "PLN", priorities: [] });
        setSources(null);
        setView("results");
      }
      return finalOffers;
    }
  };

  // Voice agent runs the same pipeline (voice bypasses the typed clarify tiles —
  // it collects answers by speech instead), then hands back a spoken summary.
  const voiceSearch = async (voiceQuery: string, answers: ClarifyAnswer[]): Promise<string> => {
    setQuery(voiceQuery);
    const list = await runSearch(voiceQuery, answers.length ? answers : [{ question: "preferences", answer: "no preference" }]);
    if (!list.length) return "I couldn't find any verified offers. Try describing it a little differently.";
    try {
      const data = await jsonRequest<{ say: string }>("/api/voice/summary", { offers: list.slice(0, 5), intent: voiceQuery });
      if (data.say) return data.say;
    } catch {
      // Fall through to a simple spoken recap.
    }
    const top = list[0];
    return `Here's what I found. My top pick is the ${top.title} from ${top.seller.name}, at ${money(top.price.amountMinor, top.price.currency)}. Your results are on the screen.`;
  };

  const voice = useVoiceAgent({ country: account?.profile?.country ?? "PL", onSearch: voiceSearch });

  useEffect(() => {
    const shoppingView = view === "home" || view === "searching" || view === "results";
    if ((voice.mode === "ask" && view !== "results") || (voice.mode === "search" && !shoppingView)) {
      voice.stop();
    }
  }, [view, voice.mode, voice.stop]);

  const pickClarifyAnswer = (question: string, answer: string) => {
    setClarifyAnswers((prev) => ({ ...prev, [question]: prev[question] === answer ? "" : answer }));
  };

  const submitClarifyAnswers = () => {
    const answers = clarify
      .map((q) => ({ question: q.question, answer: clarifyAnswers[q.question] }))
      .filter((a): a is ClarifyAnswer => Boolean(a.answer));
    void runSearch(query, answers.length ? answers : [{ question: "preferences", answer: "no preference" }], referenceImage);
  };

  const skipClarify = () => {
    void runSearch(query, [{ question: "preferences", answer: "search with best guess" }], referenceImage);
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
    if (!text) return;

    // A pasted product link: drive the browser agent straight to it (after an
    // explicit confirm), no search result required. Checked before everything
    // else so a URL never gets treated as a product question.
    const link = extractProductUrl(text);
    if (link) {
      let host = link;
      try { host = new URL(link).hostname.replace(/^www\./, ""); } catch { /* keep raw link as label */ }
      setPurchase({ kind: "confirm_link", url: link, host });
      setCommand("");
      return;
    }

    if (!activeOffer) return;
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
    if (!isPurchaseIntent(text)) {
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
      const data = await jsonRequest<{ answer: string; sources?: ChatSource[] }>("/api/products/ask", {
        question,
        offer: activeOffer,
        country: account?.profile?.country ?? "PL",
        history: chat.slice(-8).map(({ role, text, offerTitle }) => ({ role, text, offerTitle })),
      });
      setChat((prev) => [...prev, {
        id: crypto.randomUUID(),
        role: "assistant",
        text: data.answer,
        sources: data.sources,
      }]);
    } catch (caught) {
      setChat((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", text: errorMessage(caught) }]);
    } finally {
      setAsking(false);
    }
  };

  const confirmPurchase = async () => {
    // Pasted-link checkout: no offer, drive the agent straight to the URL.
    if (purchase.kind === "confirm_link") {
      await runLinkCheckout(purchase.url, purchase.host);
      return;
    }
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
        productTitle: offer.title,
      });
      // On success, hold for the full animation; on failure, reject early.
      const [result] = await Promise.all([request, minAnimation]);
      await loadAccount().catch(() => null);
      timers.forEach(window.clearTimeout);
      setPurchase({ kind: "done", reference: result.orderReference, mode: result.mode, title: offer.title });
    } catch (caught) {
      timers.forEach(window.clearTimeout);
      const withCode = caught as Error & { code?: string };
      setPurchase({ kind: "blocked", message: errorMessage(caught), code: withCode.code });
    }
  };

  // Automatic checkout on a merchant's own site via the Python browser agent.
  // Shared by both entry points: a picked search result (runBrowserCheckout) and
  // a pasted product link (confirm_link → here).
  const driveBrowserCheckout = async (opts: {
    url: string;
    title: string;
    sellerName: string;
    productId?: string;
    goal?: string;
    completePayment?: boolean;
  }) => {
    const runId = crypto.randomUUID();
    const stages = [
      `Opening ${opts.sellerName}`,
      "Adding the item to the cart",
      "Filling your delivery details",
      opts.completePayment ? "Entering your saved card" : "Reaching the payment page",
      ...(opts.completePayment ? ["Submitting the order"] : []),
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
        const data = (await res.json()) as { frame?: string | null; status?: { milestone?: string; reached?: string[]; cache_hits?: number; tokens?: number; cost_usd?: number } | null };
        setPurchase((prev) => {
          if (prev.kind !== "working") return prev;
          const next = { ...prev };
          if (data.frame) next.frame = data.frame;
          if (data.status) {
            if (data.status.milestone) next.milestone = data.status.milestone;
            if (Array.isArray(data.status.reached)) next.reached = data.status.reached;
            if (typeof data.status.cache_hits === "number") next.cacheHits = data.status.cache_hits;
            if (typeof data.status.tokens === "number") next.tokens = data.status.tokens;
            if (typeof data.status.cost_usd === "number") next.cost = data.status.cost_usd;
          }
          return next;
        });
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
        url: opts.url,
        productId: opts.productId,
        title: opts.title,
        goal: opts.goal,
        prefs: opts.completePayment ? CARD_CHECKOUT_PREFS : CHECKOUT_PREFS,
        stopBeforePay: !opts.completePayment,
        runId,
        maxSteps: 40,
        timeoutMs: 240000,
      });
      stop();
      if (opts.completePayment && result.outcome === "done") {
        setPurchase({ kind: "done", reference: result.reason || "Merchant confirmation", mode: "browser_agent", title: opts.title });
      } else if (result.reachedCheckout) {
        setPurchase({ kind: "handoff", title: opts.title, seller: opts.sellerName, message: result.reason, productUrl: result.productUrl });
      } else {
        setPurchase({ kind: "blocked", message: result.reason || "The browser agent could not complete checkout.", code: result.outcome });
      }
    } catch (caught) {
      stop();
      const withCode = caught as Error & { code?: string };
      setPurchase({ kind: "blocked", message: errorMessage(caught), code: withCode.code });
    }
  };

  const runBrowserCheckout = (offer: RankedOffer) =>
    driveBrowserCheckout({ url: offer.productUrl, title: offer.title, sellerName: offer.seller.name, productId: offer.productId, completePayment: true });

  // Checkout on an arbitrary pasted product link — no offer object, so the goal
  // is generic and the store host stands in for title/seller.
  const runLinkCheckout = (url: string, host: string) =>
    driveBrowserCheckout({
      url,
      title: `Product at ${host}`,
      sellerName: host,
      goal: "Add the product shown on this page to the cart and reach the order-review / payment page.",
    });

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
      {view === "details" && <DetailsOnboarding initial={account.profile ?? blankProfile} busy={busy} error={error} onSubmit={(profile, card) => void saveProfile(profile, card)} />}
      {view === "payment" && <PaymentOnboarding account={account} busy={busy} error={error} onBack={() => setView("details")} onConnect={() => void connectPayment()} onPreview={previewApp} />}
      {view === "home" && <HomeView account={account} query={query} setQuery={setQuery} onSearch={() => void runSearch(query, [], referenceImage)} recording={recordingTarget === "query"} transcribing={transcribing} onDictate={() => void toggleDictation("query")} onAccount={() => setAccountOpen(true)} onVoice={() => { if (voice.active) voice.stop(); else void voice.start(); }} voiceActive={voice.active && voice.mode === "search"} clarify={clarify} clarifyAnswers={clarifyAnswers} onPickAnswer={pickClarifyAnswer} onSubmitAnswers={submitClarifyAnswers} onSkipClarify={skipClarify} referenceImage={referenceImage} onReferenceImage={(image) => { setReferenceImage(image); setError(""); }} onReferenceImageError={setError} />}
      {view === "searching" && <SearchingView query={query} understanding={understanding} stages={stageState} sites={sites} matched={matched} />}
      {view === "results" && <ResultsView offers={offers} activeOffer={activeOffer} intent={intent} sources={sources} command={command} setCommand={setCommand} onCommand={() => void executeCommand()} onNewSearch={() => { voice.stop(); setClarify([]); setReferenceImage(null); setError(""); setView("home"); }} onAccount={() => setAccountOpen(true)} recording={recordingTarget === "command"} transcribing={transcribing} onDictate={() => void toggleDictation("command")} onVoice={() => { if (voice.active) voice.stop(); else void voice.startAsk(() => ({ offers: offersContextRef.current, activeOfferId: activeOfferIdRef.current })); }} voiceAsking={voice.active} voiceLine={voice.caption} voiceHeard={voice.heard} voiceStatus={voice.status} setOfferRef={setOfferRef} onPrevious={() => moveOffer(-1)} onNext={() => moveOffer(1)} purchase={purchase} paymentLabel={account?.payment.connected ? `${account.payment.brand ?? "Card"} •••• ${account.payment.last4 ?? "••••"}` : undefined} confirmPurchase={() => void confirmPurchase()} dismissPurchase={() => {
        const wasDone = purchase.kind === "done" || purchase.kind === "handoff";
        setPurchase({ kind: "idle" });
        if (wasDone) { setChat([]); setCommand(""); setView("home"); }
      }} chat={chat} asking={asking} />}
      {error && ["home", "results"].includes(view) && <div className="global-error" role="status"><WarningCircle weight="fill" /><span>{error}</span><button onClick={() => setError("")} aria-label="Dismiss error"><X weight="bold" /></button></div>}
      {accountOpen && <AccountSheet account={account} onClose={() => setAccountOpen(false)} onConnectPayment={() => { setAccountOpen(false); setView("payment"); }} onEdit={() => { setAccountOpen(false); setView("details"); }} onSignOut={() => void signOut()} />}
      {voice.active && !voice.overlayHidden && (
        <VoiceOverlay status={voice.status} caption={voice.caption} heard={voice.heard} level={voice.level} error={voice.error} onStop={voice.stop} />
      )}
    </>
  );
}
