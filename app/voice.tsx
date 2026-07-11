"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Microphone, SpinnerGap, Waveform, X } from "@phosphor-icons/react";
import type { ClarifyAnswer, ClarifyQuestion, RankedOffer } from "@/lib/types";

export type VoiceStatus = "idle" | "speaking" | "listening" | "thinking" | "searching";
export type VoiceMode = "search" | "ask" | null;
// Latest results context, read fresh at each question so answers track whichever
// offer the buyer is currently viewing.
export type AskContext = () => { offers: RankedOffer[]; activeOfferId: string };

type PlanResponse = {
  ready: boolean;
  refined: { searchQuery: string; understanding: string; summary: string };
  questions?: ClarifyQuestion[];
  say?: string;
  error?: string;
};

// Runs the full search pipeline for the collected query + answers and returns a
// short spoken summary (top pick) to read back, or "" to stay silent.
type VoiceSearch = (query: string, answers: ClarifyAnswer[]) => Promise<string>;

const YES = /\b(yes|yeah|yep|yup|sure|ok|okay|okey|go|search|do it|proceed|confirm|confirmed|correct|right|sounds good|please do)\b/i;
const NO = /\b(no|nope|nah|cancel|stop|wait|not yet|never ?mind|hold on)\b/i;

export function useVoiceAgent({ country, onSearch }: { country: string; onSearch: VoiceSearch }) {
  const [active, setActive] = useState(false);
  const [mode, setMode] = useState<VoiceMode>(null);
  const [status, setStatus] = useState<VoiceStatus>("idle");
  const [caption, setCaption] = useState("");
  const [heard, setHeard] = useState("");
  const [level, setLevel] = useState(0);
  const [error, setError] = useState("");
  // Once the search starts, the overlay is dismissed so the buyer sees the live
  // pipeline and results; the agent keeps narrating over them by voice only.
  const [overlayHidden, setOverlayHidden] = useState(false);

  const abortedRef = useRef(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const teardown = useCallback(() => {
    abortedRef.current = true;
    if (audioRef.current) { audioRef.current.pause(); audioRef.current = null; }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const stop = useCallback(() => {
    teardown();
    setActive(false);
    setMode(null);
    setStatus("idle");
    setCaption("");
    setHeard("");
    setLevel(0);
    setOverlayHidden(false);
  }, [teardown]);

  useEffect(() => () => teardown(), [teardown]);

  // --- Speak: TTS a line, play it, resolve when playback ends. ---------------
  const speak = useCallback(async (text: string) => {
    if (abortedRef.current || !text) return;
    setStatus("speaking");
    setCaption(text);
    setHeard("");
    try {
      const response = await fetch("/api/voice/speak", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok || !response.body) throw new Error("speech failed");
      const blob = await response.blob();
      if (abortedRef.current) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      await new Promise<void>((resolve) => {
        audio.onended = () => resolve();
        audio.onerror = () => resolve();
        void audio.play().catch(() => resolve());
      });
      URL.revokeObjectURL(url);
      audioRef.current = null;
    } catch {
      // Speech is best-effort; caption already shows the line.
    }
  }, []);

  // --- Listen: record with silence detection, then transcribe. ---------------
  const listen = useCallback(async (): Promise<string> => {
    if (abortedRef.current) return "";
    setStatus("listening");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError("Microphone permission denied.");
      throw new Error("mic denied");
    }
    streamRef.current = stream;
    const ctx = new AudioContext();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => { if (event.data.size > 0) chunks.push(event.data); };

    const blob = await new Promise<Blob>((resolve) => {
      let vadTimer = 0;
      const started = Date.now();
      let speechStart = 0;
      let lastLoud = 0;
      const SILENCE = 1200; // ms of quiet after speech ends the turn
      const MIN_SPEECH = 300;
      const NO_SPEECH_TIMEOUT = 8000;
      const MAX = 15000;
      const THRESHOLD = 0.045;

      recorder.onstop = () => {
        window.clearTimeout(vadTimer);
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        setLevel(0);
        resolve(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
      };
      const stopRec = () => { if (recorder.state !== "inactive") recorder.stop(); };

      const tick = () => {
        if (abortedRef.current) return stopRec();
        analyser.getByteTimeDomainData(samples);
        let sum = 0;
        for (let i = 0; i < samples.length; i += 1) { const v = (samples[i] - 128) / 128; sum += v * v; }
        const rms = Math.sqrt(sum / samples.length);
        setLevel(Math.min(1, rms * 6));
        const now = Date.now();
        if (rms > THRESHOLD) { lastLoud = now; if (!speechStart) speechStart = now; }
        const heardEnough = speechStart && now - speechStart > MIN_SPEECH;
        if (heardEnough && now - lastLoud > SILENCE) return stopRec();
        if (!speechStart && now - started > NO_SPEECH_TIMEOUT) return stopRec();
        if (now - started > MAX) return stopRec();
        vadTimer = window.setTimeout(tick, 80);
      };
      recorder.start();
      tick();
    });

    streamRef.current = null;
    if (abortedRef.current || blob.size < 1200) return "";
    setStatus("thinking");
    try {
      const form = new FormData();
      form.append("audio", new File([blob], "voice.webm", { type: blob.type || "audio/webm" }));
      const response = await fetch("/api/transcribe", { method: "POST", body: form });
      const data = (await response.json().catch(() => ({}))) as { text?: string };
      const text = (data.text ?? "").trim();
      setHeard(text);
      return text;
    } catch {
      return "";
    }
  }, []);

  const plan = useCallback(async (query: string, answers: ClarifyAnswer[], round: number): Promise<PlanResponse> => {
    const response = await fetch("/api/voice/plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, answers, country, round }),
    });
    const data = (await response.json().catch(() => ({}))) as PlanResponse;
    if (!response.ok) throw new Error(data.error ?? "planning failed");
    return data;
  }, [country]);

  // --- Orchestration: the full spoken conversation. --------------------------
  const start = useCallback(async () => {
    abortedRef.current = false;
    setActive(true);
    setMode("search");
    setError("");
    setHeard("");
    setOverlayHidden(false);
    try {
      if (typeof AudioContext === "undefined") throw new Error("Voice is not supported in this browser.");

      await speak("Hi, I'm your Boscart voice agent. What are you shopping for today?");
      let query = await listen();
      if (abortedRef.current) return;
      if (!query) {
        await speak("I didn't catch that. Tap the mic and tell me what you're looking for.");
        query = await listen();
        if (abortedRef.current) return;
        if (!query) { await speak("No worries — tap the voice button whenever you're ready."); stop(); return; }
      }

      // CONFIRM gate — reframe, ask to search, absorb extra detail until yes.
      let current = await plan(query, [], 0);
      for (;;) {
        if (abortedRef.current) return;
        const understanding = current.refined.understanding.replace(/^I(?:['’]ll| will| will now|'ll now)? ?search for /i, "").replace(/\.$/, "");
        await speak(`Okay — you're looking for ${understanding}. Should I search now, or would you like to add more?`);
        const reply = await listen();
        if (abortedRef.current) return;
        if (NO.test(reply) && !YES.test(reply)) { await speak("Alright, cancelled. Tap the voice button to start over."); stop(); return; }
        if (YES.test(reply) || reply === "") break;
        query = `${query}. ${reply}`;
        setStatus("thinking");
        current = await plan(query, [], 0);
      }

      // CLARIFY — ask questions by voice, judge, up to two rounds.
      const answers: ClarifyAnswer[] = [];
      let round = 1;
      while (!current.ready && (current.questions?.length ?? 0) > 0 && round <= 2) {
        if (current.say) await speak(current.say);
        for (const question of current.questions ?? []) {
          if (abortedRef.current) return;
          await speak(question.question);
          const answer = await listen();
          if (abortedRef.current) return;
          answers.push({ question: question.question, answer: answer || "no preference" });
        }
        setStatus("thinking");
        current = await plan(query, answers, round);
        round += 1;
      }

      // SEARCH — dismiss the overlay so the buyer watches the live pipeline and
      // results while the agent narrates by voice only.
      if (abortedRef.current) return;
      await speak("Perfect. Searching the stores for you now.");
      setOverlayHidden(true);
      setStatus("searching");
      const summary = await onSearch(query, answers);
      if (abortedRef.current) return;
      if (summary) await speak(summary);
      // The search agent ends here — the buyer keeps the results and can start
      // the results Q&A mode from the composer's voice button.
      stop();
    } catch (caught) {
      if (abortedRef.current) return;
      setError(caught instanceof Error ? caught.message : "Voice agent failed");
      setStatus("idle");
      setActive(false);
      setMode(null);
    }
  }, [listen, onSearch, plan, speak, stop]);

  // --- Ask a question about the current results (uses all offers as context). -
  const ask = useCallback(async (question: string, ctx: { offers: RankedOffer[]; activeOfferId: string }): Promise<string> => {
    const response = await fetch("/api/voice/ask", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question, offers: ctx.offers.slice(0, 10), activeOfferId: ctx.activeOfferId }),
    });
    const data = (await response.json().catch(() => ({}))) as { answer?: string };
    return (data.answer ?? "").trim();
  }, []);

  const DONE = /^(no|nope|nothing|that'?s all|that is all|i'?m good|im good|done|stop|thanks|thank you|goodbye|bye|nah)\b/i;

  // Results Q&A mode — never shows the overlay; the composer voice button lights
  // up instead. Loops question → answer using the live results context.
  const startAsk = useCallback(async (getContext: AskContext) => {
    abortedRef.current = false;
    setActive(true);
    setMode("ask");
    setOverlayHidden(true); // never overlay in results Q&A
    setError("");
    setHeard("");
    try {
      if (typeof AudioContext === "undefined") throw new Error("Voice is not supported in this browser.");
      await speak("Sure — what would you like to know about these options?");
      for (;;) {
        if (abortedRef.current) return;
        const question = await listen();
        if (abortedRef.current) return;
        if (!question) { await speak("I didn't catch that. What would you like to know?"); continue; }
        if (DONE.test(question.trim()) && question.trim().split(/\s+/).length <= 5) {
          await speak("Okay, happy shopping!");
          break;
        }
        setStatus("thinking");
        const answer = await ask(question, getContext());
        if (abortedRef.current) return;
        await speak(answer || "That detail isn't listed. You could confirm it with the seller.");
      }
      stop();
    } catch (caught) {
      if (abortedRef.current) return;
      setError(caught instanceof Error ? caught.message : "Voice agent failed");
      setStatus("idle");
      setActive(false);
      setMode(null);
    }
  }, [ask, listen, speak, stop]);

  return { active, mode, status, caption, heard, level, error, overlayHidden, start, startAsk, stop };
}

export function VoiceOverlay({
  status,
  caption,
  heard,
  level,
  error,
  onStop,
}: {
  status: VoiceStatus;
  caption: string;
  heard: string;
  level: number;
  error: string;
  onStop: () => void;
}) {
  const label =
    status === "listening" ? "Listening…" :
    status === "thinking" ? "Thinking…" :
    status === "searching" ? "Searching…" :
    "Speaking…";
  const scale = status === "listening" ? 1 + level * 0.35 : 1;

  return (
    <div className="voice-backdrop" role="dialog" aria-modal="true" aria-label="Voice agent">
      <button className="voice-close" onClick={onStop} aria-label="End voice session"><X weight="bold" /></button>
      <div className={`voice-stage ${status}`}>
        <div className="voice-orb" style={{ transform: `scale(${scale.toFixed(3)})` }}>
          <span className="voice-orb-core" />
          <span className="voice-orb-ring" />
          <span className="voice-orb-ring two" />
        </div>
        <div className="voice-status-line">
          {status === "thinking" || status === "searching" ? <SpinnerGap className="spin" /> : status === "listening" ? <Microphone weight="fill" /> : <Waveform weight="fill" />}
          <span>{label}</span>
        </div>
      </div>
      <div className="voice-captions" aria-live="polite">
        {caption && <p className="voice-caption-agent">{caption}</p>}
        {heard && <p className="voice-caption-user">“{heard}”</p>}
        {error && <p className="voice-caption-error">{error}</p>}
      </div>
      <button className="voice-end-button" onClick={onStop}>End voice</button>
    </div>
  );
}
