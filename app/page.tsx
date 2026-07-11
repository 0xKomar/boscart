"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AccountSettings, Offer, PurchaseApproval, SelectedOption } from "@/lib/types";

type ChatMessage = { id: string; role: "agent" | "user"; text: string };
type AuditEvent = { time: string; title: string; detail: string; tone?: "active" | "done" | "warn" };
type CatalogMode = "demo" | "live" | "demo_fallback";
type RealtimeFunctionCall = {
  type?: string;
  name?: string;
  call_id?: string;
  arguments?: string;
};
type RealtimeEvent = {
  type?: string;
  transcript?: string;
  error?: { message?: string };
  response?: { output?: RealtimeFunctionCall[] };
};

const initialMessages: ChatMessage[] = [
  {
    id: "welcome",
    role: "agent",
    text: "Tell me what you want to buy. I’ll compare live offers, pin the exact variant, and ask before checkout opens.",
  },
];

const defaultAccountSettings: AccountSettings = {
  buyer: {
    fullName: "",
    email: "",
    phone: "",
    addressLine1: "",
    addressLine2: "",
    city: "",
    postalCode: "",
    country: "PL",
  },
  preferredWallet: "shop_pay",
  billingSameAsShipping: true,
  allowConversationalApproval: true,
  automaticCheckoutWhenSupported: true,
};

const accountStorageKey = "parcel-account-settings-v1";

function isExactPurchaseConfirmation(text: string) {
  const normalized = text.toLowerCase().replace(/[^a-z\s]/g, "").replace(/\s+/g, " ").trim();
  return ["confirm purchase", "i confirm purchase", "i confirm this purchase"].includes(normalized);
}

function profileComplete(settings: AccountSettings) {
  const buyer = settings.buyer;
  return Boolean(
    buyer.fullName.trim() && buyer.email.trim() && buyer.addressLine1.trim() &&
    buyer.city.trim() && buyer.postalCode.trim() && buyer.country.trim(),
  );
}

function money(amountMinor: number, currency: string) {
  return new Intl.NumberFormat("en-PL", {
    style: "currency",
    currency,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}

function timeNow() {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date());
}

function messageText(error: unknown) {
  return error instanceof Error ? error.message : "Unexpected error";
}

async function postJson<T>(path: string, body?: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status})`);
  return data;
}

function defaultSelections(offer: Offer) {
  return Object.fromEntries(
    offer.options.flatMap((option) => {
      const selected = offer.selectedOptions.find(
        (current) => current.name.toLowerCase() === option.name.toLowerCase(),
      );
      const label = selected?.label ?? option.values[0];
      return label ? [[option.name, label]] : [];
    }),
  );
}

function selectedOptionList(offer: Offer, values: Record<string, string>): SelectedOption[] {
  const fromControls = offer.options.flatMap((option) => {
    const label = values[option.name];
    return label ? [{ name: option.name, label }] : [];
  });
  return fromControls.length > 0 ? fromControls : offer.selectedOptions;
}

function Icon({ children }: { children: React.ReactNode }) {
  return <span className="icon" aria-hidden="true">{children}</span>;
}

export default function Home() {
  const [offers, setOffers] = useState<Offer[]>([]);
  const [selected, setSelected] = useState<Offer | null>(null);
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [audit, setAudit] = useState<AuditEvent[]>([
    { time: "—", title: "Session ready", detail: "No purchase authorized", tone: "active" },
  ]);
  const [query, setQuery] = useState("wireless mouse under 80 PLN");
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<CatalogMode>("demo");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(true);
  const [purchaseBusy, setPurchaseBusy] = useState(false);
  const [approval, setApproval] = useState<PurchaseApproval | null>(null);
  const [approvalSeconds, setApprovalSeconds] = useState(0);
  const [quantity, setQuantity] = useState(1);
  const [voiceState, setVoiceState] = useState<"idle" | "connecting" | "live" | "error">("idle");
  const [voiceNote, setVoiceNote] = useState("");
  const [settings, setSettings] = useState<AccountSettings>(defaultAccountSettings);
  const [settingsDraft, setSettingsDraft] = useState<AccountSettings>(defaultAccountSettings);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const peerRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RTCDataChannel | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const offersRef = useRef<Offer[]>([]);
  const approvalRef = useRef<PurchaseApproval | null>(null);
  const settingsRef = useRef<AccountSettings>(defaultAccountSettings);

  useEffect(() => {
    offersRef.current = offers;
  }, [offers]);

  useEffect(() => {
    approvalRef.current = approval;
  }, [approval]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(accountStorageKey);
      if (stored) {
        const parsed = JSON.parse(stored) as Partial<AccountSettings>;
        const next: AccountSettings = {
          ...defaultAccountSettings,
          ...parsed,
          buyer: { ...defaultAccountSettings.buyer, ...parsed.buyer },
        };
        setSettings(next);
        setSettingsDraft(next);
      }
    } catch {
      setWarning("Saved account settings could not be read on this device.");
    } finally {
      setSettingsLoaded(true);
    }
  }, []);

  const addAudit = useCallback((title: string, detail: string, tone: AuditEvent["tone"] = "done") => {
    setAudit((current) => [{ time: timeNow(), title, detail, tone }, ...current].slice(0, 5));
  }, []);

  const clearApproval = useCallback(() => {
    approvalRef.current = null;
    setApproval(null);
  }, []);

  const runSearch = useCallback(async (searchQuery: string, fromUser = false) => {
    const normalized = searchQuery.trim() || "wireless mouse";
    setSearching(true);
    setError("");
    setWarning("");
    setQuery(normalized);
    if (fromUser) {
      setMessages((current) => [
        ...current,
        { id: crypto.randomUUID(), role: "user", text: normalized },
      ]);
    }

    try {
      const data = await postJson<{
        offers: Offer[];
        mode: CatalogMode;
        warning?: string;
      }>("/api/products/search", { query: normalized, country: "PL" });
      const nextOffers = Array.isArray(data.offers) ? data.offers : [];
      setOffers(nextOffers);
      offersRef.current = nextOffers;
      setMode(data.mode ?? "demo");
      setWarning(data.warning ?? "");
      setSelected(null);
      setSelectedOptions({});
      clearApproval();
      setQuantity(1);
      addAudit("Search completed", `${nextOffers.length} live candidates normalized`, "done");
      if (fromUser) {
        setMessages((current) => [
          ...current,
          {
            id: crypto.randomUUID(),
            role: "agent",
            text: nextOffers.length > 0
              ? `I found ${nextOffers.length} matches. Select one and I’ll refresh its exact merchant variant before approval.`
              : "No matching live offers found. Try broader wording or a higher budget.",
          },
        ]);
      }
      return nextOffers;
    } catch (caught) {
      const detail = messageText(caught);
      setError(detail);
      addAudit("Search failed", detail, "warn");
      if (fromUser) {
        setMessages((current) => [
          ...current,
          { id: crypto.randomUUID(), role: "agent", text: `Catalog error: ${detail}` },
        ]);
      }
      return null;
    } finally {
      setSearching(false);
    }
  }, [addAudit, clearApproval]);

  useEffect(() => {
    void runSearch("wireless mouse under 80 PLN");
  }, [runSearch]);

  const chooseOffer = useCallback((offer: Offer) => {
    setSelected(offer);
    setSelectedOptions(defaultSelections(offer));
    clearApproval();
    setQuantity(1);
    setError("");
    addAudit("Offer selected", `${offer.title} · ${offer.seller.name}`, "active");
    setMessages((current) => [
      ...current,
      {
        id: crypto.randomUUID(),
        role: "agent",
        text: `${offer.title} is pinned. Review its options, then refresh merchant data before approval.`,
      },
    ]);
  }, [addAudit, clearApproval]);

  const changeOption = (name: string, label: string) => {
    setSelectedOptions((current) => ({ ...current, [name]: label }));
    clearApproval();
    setError("");
    addAudit("Variant changed", `${name}: ${label} · totals must refresh`, "active");
  };

  const changeQuantity = (next: number) => {
    setQuantity(Math.max(1, Math.min(5, next)));
    clearApproval();
  };

  const preparePurchase = async () => {
    if (!selected) return;
    setPurchaseBusy(true);
    setError("");
    try {
      const data = await postJson<{ approval: PurchaseApproval }>("/api/purchase/prepare", {
        productId: selected.productId,
        variantId: selected.variantId,
        selected: selectedOptionList(selected, selectedOptions),
        quantity,
        country: "PL",
      });
      setApproval(data.approval);
      approvalRef.current = data.approval;
      setSelected(data.approval.offer);
      setSelectedOptions(defaultSelections(data.approval.offer));
      addAudit(
        "Merchant data refreshed",
        `${money(data.approval.totalMinor, data.approval.currency)} ${data.approval.totalKind}`,
        "done",
      );
      addAudit("Approval ready", "Waiting for button or exact conversational confirmation", "active");
    } catch (caught) {
      const detail = messageText(caught);
      setError(detail);
      addAudit("Approval blocked", detail, "warn");
    } finally {
      setPurchaseBusy(false);
    }
  };

  const approvePurchase = useCallback(async (source: "button" | "text" | "voice" = "button") => {
    const pending = approvalRef.current;
    if (!pending || pending.status !== "awaiting_approval") {
      throw new Error("No exact purchase contract is awaiting confirmation.");
    }
    setPurchaseBusy(true);
    setError("");
    try {
      const data = await postJson<{ approval: PurchaseApproval }>("/api/purchase/approve", {
        approvalId: pending.approvalId,
      });
      setApproval(data.approval);
      approvalRef.current = data.approval;
      addAudit("User approved", `${source} confirmation · exact one-use authorization`, "done");
      setMessages((current) => [
        ...current,
        {
          id: crypto.randomUUID(),
          role: "agent",
          text: settingsRef.current.automaticCheckoutWhenSupported
            ? "Confirmed. This merchant still requires secure checkout handoff because delegated wallet payment is not connected. No payment has been made yet."
            : "Confirmed. Secure merchant checkout can now open once. No payment has been made yet.",
        },
      ]);
      return data.approval;
    } catch (caught) {
      const detail = messageText(caught);
      setError(detail);
      addAudit("Approval failed", detail, "warn");
      throw caught;
    } finally {
      setPurchaseBusy(false);
    }
  }, [addAudit]);

  const openCheckout = async () => {
    if (!approval) return;
    const popup = window.open("about:blank", "parcel-secure-checkout");
    if (popup) popup.opener = null;
    setPurchaseBusy(true);
    setError("");
    try {
      const data = await postJson<{ approval: PurchaseApproval; checkoutUrl: string }>(
        "/api/purchase/execute",
        { approvalId: approval.approvalId },
      );
      setApproval(data.approval);
      approvalRef.current = data.approval;
      addAudit("Checkout opened", "One-use approval consumed; merchant review required", "active");
      if (popup) {
        popup.location.replace(data.checkoutUrl);
      } else {
        throw new Error("Popup blocked. Allow popups, prepare a new approval, and retry.");
      }
    } catch (caught) {
      popup?.close();
      const detail = messageText(caught);
      setError(detail);
      addAudit("Checkout blocked", detail, "warn");
    } finally {
      setPurchaseBusy(false);
    }
  };

  useEffect(() => {
    if (!approval || !["awaiting_approval", "approved"].includes(approval.status)) {
      setApprovalSeconds(0);
      return;
    }
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((new Date(approval.expiresAt).getTime() - Date.now()) / 1000));
      setApprovalSeconds(remaining);
      if (remaining === 0) {
        setApproval((current) => {
          const expired = current ? { ...current, status: "expired" as const } : current;
          approvalRef.current = expired;
          return expired;
        });
        setError("Approval expired. Refresh merchant data before approving again.");
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [approval?.approvalId, approval?.expiresAt, approval?.status]);

  const submitDraft = () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    if (isExactPurchaseConfirmation(text)) {
      setMessages((current) => [
        ...current,
        { id: crypto.randomUUID(), role: "user", text },
      ]);
      if (!settings.allowConversationalApproval) {
        setMessages((current) => [
          ...current,
          { id: crypto.randomUUID(), role: "agent", text: "Text and voice confirmation are disabled in account settings." },
        ]);
        return;
      }
      void approvePurchase("text").catch(() => undefined);
      return;
    }
    void runSearch(text, true);
  };

  const openSettings = () => {
    setSettingsDraft(settings);
    setSettingsOpen(true);
  };

  const saveSettings = () => {
    const next: AccountSettings = {
      ...settingsDraft,
      buyer: Object.fromEntries(
        Object.entries(settingsDraft.buyer).map(([key, value]) => [key, value.trim()]),
      ) as AccountSettings["buyer"],
    };
    window.localStorage.setItem(accountStorageKey, JSON.stringify(next));
    setSettings(next);
    settingsRef.current = next;
    setSettingsOpen(false);
    addAudit("Account settings saved", profileComplete(next) ? "Buyer profile ready on this device" : "Partial buyer profile saved", "done");
  };

  const stopVoiceResources = useCallback(() => {
    channelRef.current?.close();
    peerRef.current?.close();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    if (audioRef.current) audioRef.current.srcObject = null;
    channelRef.current = null;
    peerRef.current = null;
    streamRef.current = null;
    audioRef.current = null;
  }, []);

  const disconnectVoice = useCallback(() => {
    stopVoiceResources();
    setVoiceState("idle");
    setVoiceNote("");
  }, [stopVoiceResources]);

  useEffect(() => () => stopVoiceResources(), [stopVoiceResources]);

  const handleRealtimeFunction = useCallback(async (
    call: RealtimeFunctionCall,
    channel: RTCDataChannel,
  ) => {
    if (!call.call_id || !call.name) return;
    let output: unknown;
    try {
      const args = JSON.parse(call.arguments ?? "{}") as { query?: string; position?: number };
      if (call.name === "search_products") {
        const nextOffers = await runSearch(args.query ?? "wireless mouse", false);
        if (!nextOffers) throw new Error("Catalog search failed");
        output = {
          offers: nextOffers.slice(0, 6).map((offer, index) => ({
            position: index + 1,
            title: offer.title,
            seller: offer.seller.name,
            price: money(offer.price.amountMinor, offer.price.currency),
            availability: offer.availability,
          })),
        };
      } else if (call.name === "select_offer") {
        const position = Number(args.position);
        const offer = offersRef.current[position - 1];
        if (!offer) throw new Error("Offer position is not available");
        chooseOffer(offer);
        output = {
          selected: offer.title,
          seller: offer.seller.name,
          options: offer.options,
          next_step: "Ask buyer to review options and click Refresh & prepare approval.",
        };
      } else if (call.name === "confirm_purchase") {
        if (!settingsRef.current.allowConversationalApproval) {
          throw new Error("Voice confirmation is disabled in account settings");
        }
        const confirmed = await approvePurchase("voice");
        output = {
          confirmed: true,
          approval_id: confirmed.approvalId,
          payment_completed: false,
          next_step: "Explain that secure merchant handoff is still required because delegated wallet payment is not connected.",
        };
      } else {
        throw new Error("Unknown tool");
      }
    } catch (caught) {
      output = { error: messageText(caught) };
    }

    if (channel.readyState !== "open") return;
    channel.send(JSON.stringify({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: call.call_id,
        output: JSON.stringify(output),
      },
    }));
    channel.send(JSON.stringify({ type: "response.create" }));
  }, [approvePurchase, chooseOffer, runSearch]);

  const connectVoice = async () => {
    if (voiceState === "live" || voiceState === "connecting") {
      disconnectVoice();
      return;
    }
    setVoiceState("connecting");
    setVoiceNote("Requesting microphone…");
    setError("");

    try {
      const tokenData = await postJson<{ value: string; model: string }>("/api/realtime-token");
      const peer = new RTCPeerConnection();
      const audio = new Audio();
      audio.autoplay = true;
      audioRef.current = audio;
      peer.ontrack = (event) => {
        audio.srcObject = event.streams[0];
      };

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));

      const channel = peer.createDataChannel("oai-events");
      channelRef.current = channel;
      peerRef.current = peer;
      channel.onopen = () => {
        setVoiceState("live");
        setVoiceNote("Listening — speak naturally");
        addAudit("Voice connected", "Realtime session and shopping tools active", "done");
      };
      channel.onmessage = (event) => {
        let message: RealtimeEvent;
        try {
          message = JSON.parse(event.data) as RealtimeEvent;
        } catch {
          return;
        }
        if (message.type === "conversation.item.input_audio_transcription.completed" && message.transcript) {
          setMessages((current) => [
            ...current,
            { id: crypto.randomUUID(), role: "user", text: message.transcript! },
          ]);
        }
        if (message.type === "response.output_audio_transcript.done" && message.transcript) {
          setMessages((current) => [
            ...current,
            { id: crypto.randomUUID(), role: "agent", text: message.transcript! },
          ]);
        }
        if (message.type === "response.done") {
          for (const call of message.response?.output ?? []) {
            if (call.type === "function_call") void handleRealtimeFunction(call, channel);
          }
        }
        if (message.type === "error") {
          setVoiceState("error");
          setVoiceNote(message.error?.message ?? "Realtime session error");
        }
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === "failed") {
          stopVoiceResources();
          setVoiceState("error");
          setVoiceNote("Voice connection failed");
        }
      };

      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const sdpResponse = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST",
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${tokenData.value}`,
          "Content-Type": "application/sdp",
        },
      });
      if (!sdpResponse.ok) throw new Error("Could not connect to Realtime session");
      await peer.setRemoteDescription({ type: "answer", sdp: await sdpResponse.text() });
    } catch (caught) {
      stopVoiceResources();
      setVoiceState("error");
      setVoiceNote(messageText(caught));
      addAudit("Voice unavailable", messageText(caught), "warn");
    }
  };

  const itemTotal = selected ? selected.price.amountMinor * quantity : 0;
  const shippingTotal = selected?.shippingMinor === null || !selected
    ? null
    : selected.shippingMinor * quantity;
  const displayedTotal = itemTotal + (shippingTotal ?? 0);
  const expiryLabel = `${String(Math.floor(approvalSeconds / 60)).padStart(2, "0")}:${String(approvalSeconds % 60).padStart(2, "0")}`;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-lockup"><span className="brand-mark">P</span><span>parcel</span><span className="brand-sub">agentic shopping</span></div>
        <div className="topbar-right"><span className="status-dot" /><span>Protected flow</span><span className="topbar-divider" /><button className="settings-trigger" onClick={openSettings}>Account settings</button><span className="session-pill">SESSION 01 / {mode === "live" ? "LIVE" : "DEMO"}</span></div>
      </header>

      <section className="hero-strip">
        <div><p className="eyebrow">The purchase protocol</p><h1>Buy with intent.<br /><em>Keep control.</em></h1></div>
        <div className="hero-copy"><p>Parcel turns a spoken or typed request into a live, reviewable purchase — with a refreshed merchant offer and a human click before checkout opens.</p><div className="hero-meta"><span>01 / Discover</span><span>02 / Compare</span><span>03 / Approve</span></div></div>
      </section>

      <section className="workspace-grid">
        <aside className="panel conversation-panel">
          <div className="panel-head"><div><span className="panel-index">01</span><h2>Conversation</h2></div><span className={`mode-chip ${mode === "live" ? "live" : ""}`}><i />{mode === "live" ? "LIVE CATALOG" : mode === "demo_fallback" ? "DEMO FALLBACK" : "DEMO CATALOG"}</span></div>
          <div className="assistant-line"><div className="assistant-avatar">P</div><div><strong>Parcel concierge</strong><span>{voiceState === "live" ? "Listening now" : "Ready when you are"}</span></div></div>
          <div className="messages" aria-live="polite">
            {messages.map((message) => <div className={`message ${message.role}`} key={message.id}><span className="message-role">{message.role === "agent" ? "P /" : "YOU /"}</span><p>{message.text}</p></div>)}
            {searching && <div className="typing"><span /><span /><span /> searching catalog</div>}
          </div>
          <div className="composer-wrap">
            <textarea aria-label="Shopping request" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitDraft(); } }} placeholder="Try: find a carry-on under 500 PLN" rows={2} />
            <div className="composer-actions"><button className={`voice-button ${voiceState === "live" ? "recording" : ""}`} onClick={() => void connectVoice()} aria-label={voiceState === "live" ? "Stop voice" : "Start voice"}><Icon>{voiceState === "live" ? "■" : "⌁"}</Icon>{voiceState === "connecting" ? "Connecting…" : voiceState === "live" ? "Stop voice" : "Speak"}</button><button className="send-button" onClick={submitDraft} aria-label="Send request" disabled={searching}><Icon>↗</Icon></button></div>
            {voiceNote && <div className={`voice-note ${voiceState === "error" ? "error" : ""}`}>{voiceNote}</div>}
          </div>
        </aside>

        <section className="panel offers-panel" aria-busy={searching}>
          <div className="panel-head offers-head"><div><span className="panel-index">02</span><h2>Live offers</h2></div><span className="result-count">{offers.length.toString().padStart(2, "0")} MATCHES</span></div>
          <div className="query-row"><span className="query-prefix">SEARCH /</span><span className="query-text">{query}</span><button className="refresh-button" onClick={() => void runSearch(query)} aria-label="Refresh search" disabled={searching}><Icon>↻</Icon></button></div>
          <div className="filters"><span className="filter active">Live inventory</span><span className="filter">Merchant prices</span><span className="filter">Ships to Poland</span></div>
          {(error || warning) && <div className={`notice ${error ? "error" : "warning"}`} role="status">{error || warning}</div>}
          <div className="offer-list">
            {searching && offers.length === 0 ? Array.from({ length: 3 }).map((_, index) => <div className="offer-skeleton" key={index}><div /><span /><span /></div>) : offers.map((offer, index) => {
              const isSelected = offer.offerId === selected?.offerId;
              return <article className={`offer-card ${isSelected ? "selected" : ""}`} key={offer.offerId} onClick={() => chooseOffer(offer)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") chooseOffer(offer); }} role="button" tabIndex={0} aria-label={`Select ${offer.title}`}>
                <div className="offer-image-wrap"><img src={offer.imageUrl} alt={offer.title} className="offer-image" /><span className="offer-number">{String(index + 1).padStart(2, "0")}</span>{isSelected && <span className="selected-badge">SELECTED</span>}</div>
                <div className="offer-content"><div className="offer-title-row"><h3>{offer.title}</h3><span className="offer-price">{money(offer.price.amountMinor, offer.price.currency)}</span></div><p>{offer.description || "Merchant description unavailable."}</p><div className="offer-meta"><span className="seller-name">{offer.seller.name}</span>{offer.rating > 0 && <span className="rating">★ {offer.rating.toFixed(1)} <small>({offer.reviewCount})</small></span>}<span className="shipping">{offer.shippingEstimate}</span></div><div className="offer-footer"><span className={`checkout-label ${offer.checkoutMode === "agentic_ready" ? "ready" : "external"}`}><i />{offer.checkoutMode === "agentic_ready" ? "Checkout-ready" : "Merchant handoff"}</span><button className="select-button" onClick={(event) => { event.stopPropagation(); chooseOffer(offer); }}>{isSelected ? "Pinned" : "Select"}<Icon>↗</Icon></button></div></div>
              </article>;
            })}
            {!searching && offers.length === 0 && <div className="empty-review"><h3>No offers found</h3><p>Try fewer constraints or a broader product phrase.</p></div>}
          </div>
        </section>

        <aside className="panel review-panel">
          <div className="panel-head"><div><span className="panel-index">03</span><h2>Review</h2></div><span className="lock-label"><Icon>⌑</Icon> human approval</span></div>
          {selected ? <>
            <div className="selected-product"><img src={selected.imageUrl} alt={selected.title} /><div><span className="selected-kicker">PINNED OFFER</span><h3>{selected.title}</h3><p>{selected.seller.name}</p></div></div>
            {selected.options.length > 0 ? selected.options.map((option) => <div className="option-block" key={option.name}><label htmlFor={`variant-${option.name}`}>{option.name}</label><select id={`variant-${option.name}`} value={selectedOptions[option.name] ?? option.values[0] ?? ""} onChange={(event) => changeOption(option.name, event.target.value)}>{option.values.map((value) => <option key={value}>{value}</option>)}</select></div>) : <div className="option-block"><label>Variant</label><div className="verified-variant">Verified merchant variant at refresh</div></div>}
            <div className="quantity-row"><span>Quantity</span><div className="quantity-control"><button onClick={() => changeQuantity(quantity - 1)} aria-label="Decrease quantity">−</button><strong>{quantity}</strong><button onClick={() => changeQuantity(quantity + 1)} aria-label="Increase quantity">+</button></div></div>
            <div className="price-breakdown"><div><span>Item price</span><strong>{money(itemTotal, selected.price.currency)}</strong></div><div><span>Shipping</span><strong>{shippingTotal === null ? "Calculated at checkout" : shippingTotal === 0 ? "Free" : money(shippingTotal, selected.price.currency)}</strong></div><div className="total-row"><span>{shippingTotal === null ? "Verified subtotal" : "Maximum total"}</span><strong>{money(displayedTotal, selected.price.currency)}</strong></div></div>
            {!approval && <button className="primary-cta" onClick={() => void preparePurchase()} disabled={purchaseBusy || selected.availability !== "in_stock"}>{purchaseBusy ? "Refreshing merchant data…" : "Refresh & prepare approval"} <Icon>↗</Icon></button>}
            {approval?.status === "awaiting_approval" && <div className="approval-card"><span className="approval-kicker">EXACT PURCHASE CONTRACT</span><p>Approve <strong>{approval.offer.title}</strong> from <strong>{approval.offer.seller.name}</strong> for a {approval.totalKind === "maximum" ? "maximum total" : "verified subtotal"} of <strong>{money(approval.totalMinor, approval.currency)}</strong>.</p>{approval.totalKind === "subtotal" && <p>Shipping and tax remain unknown. Review final total on merchant checkout before paying.</p>}<small>Expires in {expiryLabel} · say or type “confirm purchase” · payment stays provider-hosted</small><div className="approval-actions"><button className="secondary-cta" onClick={clearApproval}>Cancel</button><button className="primary-cta" onClick={() => void approvePurchase().catch(() => undefined)} disabled={purchaseBusy}>Approve purchase <Icon>↗</Icon></button></div></div>}
            {approval?.status === "approved" && <div className="success-card"><div className="success-icon">✓</div><div><strong>Approved for one checkout</strong><p>Expires in {expiryLabel}. Merchant page still requires final total and payment review.</p></div><button className="primary-cta" onClick={() => void openCheckout()} disabled={purchaseBusy}>Open secure checkout <Icon>↗</Icon></button></div>}
            {approval?.status === "user_action_required" && <div className="success-card handoff"><div className="success-icon">↗</div><div><strong>Buyer action required</strong><p>Complete payment or authentication on merchant page. Parcel does not claim confirmation until merchant returns an order reference.</p></div><button className="secondary-cta" onClick={() => addAudit("Awaiting merchant confirmation", "No order reference observed", "active")}>Check status</button></div>}
            {approval?.status === "expired" && <button className="primary-cta" onClick={() => { clearApproval(); void preparePurchase(); }}>Refresh expired approval <Icon>↻</Icon></button>}
          </> : <div className="empty-review"><div className="empty-symbol">＋</div><h3>Choose an offer</h3><p>Your exact merchant variant, refreshed subtotal, and approval contract will appear here.</p></div>}
          <div className="account-summary"><span className="approval-kicker">ACCOUNT</span><strong>{profileComplete(settings) ? settings.buyer.fullName : "Buyer profile incomplete"}</strong><p>{profileComplete(settings) ? `${settings.buyer.city}, ${settings.buyer.country} · ${settings.preferredWallet === "shop_pay" ? "Shop Pay preferred" : "Merchant wallet preferred"}` : "Add shipping/contact details in Account settings."}</p><button className="text-button" onClick={openSettings}>{profileComplete(settings) ? "Edit settings" : "Complete settings"}</button></div>
          <div className="safety-note"><Icon>⌑</Icon><span><strong>Payment boundary</strong> Parcel stores contact/shipping locally. Card numbers, CVV, wallet passwords, OTPs, and 3DS codes never enter Parcel.</span></div>
        </aside>
      </section>

      {settingsOpen && <div className="settings-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSettingsOpen(false); }}><section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title"><div className="settings-head"><div><span className="panel-index">ACCOUNT</span><h2 id="settings-title">Checkout settings</h2></div><button className="icon-button" onClick={() => setSettingsOpen(false)} aria-label="Close settings">×</button></div><p className="settings-intro">Saved only on this device for this hackathon build. Contact and shipping can feed a future authenticated UCP checkout.</p><div className="settings-grid"><label>Full name<input value={settingsDraft.buyer.fullName} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, fullName: event.target.value } }))} autoComplete="name" /></label><label>Email<input type="email" value={settingsDraft.buyer.email} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, email: event.target.value } }))} autoComplete="email" /></label><label>Phone<input type="tel" value={settingsDraft.buyer.phone} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, phone: event.target.value } }))} autoComplete="tel" /></label><label>Address<input value={settingsDraft.buyer.addressLine1} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, addressLine1: event.target.value } }))} autoComplete="address-line1" /></label><label>Address line 2<input value={settingsDraft.buyer.addressLine2} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, addressLine2: event.target.value } }))} autoComplete="address-line2" /></label><label>City<input value={settingsDraft.buyer.city} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, city: event.target.value } }))} autoComplete="address-level2" /></label><label>Postal code<input value={settingsDraft.buyer.postalCode} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, postalCode: event.target.value } }))} autoComplete="postal-code" /></label><label>Country<select value={settingsDraft.buyer.country} onChange={(event) => setSettingsDraft((current) => ({ ...current, buyer: { ...current.buyer, country: event.target.value } }))}><option value="PL">Poland</option><option value="DE">Germany</option><option value="GB">United Kingdom</option><option value="US">United States</option></select></label></div><div className="payment-settings"><div><span className="approval-kicker">PAYMENT</span><h3>Tokenized wallet preference</h3><p>Raw card fields are intentionally unavailable. A delegated wallet token is required for invisible cross-merchant payment.</p></div><label>Preferred wallet<select value={settingsDraft.preferredWallet} onChange={(event) => setSettingsDraft((current) => ({ ...current, preferredWallet: event.target.value as AccountSettings["preferredWallet"] }))}><option value="shop_pay">Shop Pay</option><option value="merchant_wallet">Merchant saved wallet</option></select></label><div className="connection-status"><span className="status-dot warning" /><div><strong>Delegated payment not connected</strong><p>Current Global Catalog offers still require merchant handoff. Shop Pay platform registration and buyer identity linking are needed for true autopay.</p></div></div></div><div className="settings-toggles"><label><input type="checkbox" checked={settingsDraft.billingSameAsShipping} onChange={(event) => setSettingsDraft((current) => ({ ...current, billingSameAsShipping: event.target.checked }))} /><span><strong>Billing matches shipping</strong><small>Use saved address when provider supports it.</small></span></label><label><input type="checkbox" checked={settingsDraft.allowConversationalApproval} onChange={(event) => setSettingsDraft((current) => ({ ...current, allowConversationalApproval: event.target.checked }))} /><span><strong>Allow text and voice confirmation</strong><small>Requires exact phrase “confirm purchase”.</small></span></label><label><input type="checkbox" checked={settingsDraft.automaticCheckoutWhenSupported} onChange={(event) => setSettingsDraft((current) => ({ ...current, automaticCheckoutWhenSupported: event.target.checked }))} /><span><strong>Autopay when delegated wallet is supported</strong><small>Never bypasses OTP, 3DS, or merchant escalation.</small></span></label></div><div className="settings-actions"><button className="secondary-cta" onClick={() => setSettingsOpen(false)}>Cancel</button><button className="primary-cta" onClick={saveSettings} disabled={!settingsLoaded}>Save to this device</button></div></section></div>}

      <section className="audit-section"><div className="audit-heading"><div><p className="eyebrow">Receipts, not vibes</p><h2>Trust trail</h2></div><span className="audit-hash">LOCAL SESSION / NO CARD DATA</span></div><div className="audit-line">{audit.map((event) => <div className={`audit-event ${event.tone ?? ""}`} key={`${event.time}-${event.title}`}><span className="audit-dot" /><div><time>{event.time}</time><strong>{event.title}</strong><p>{event.detail}</p></div></div>)}</div></section>
      <footer className="footer"><span>PARCEL / HACKATHON BUILD 01</span><span>Live catalog · explicit approval · merchant-hosted payment</span><span>UCP commerce flow <Icon>↗</Icon></span></footer>
    </main>
  );
}
