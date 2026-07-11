import { NextResponse } from "next/server";

export const runtime = "nodejs";

const ttsModel = process.env.OPENAI_TTS_MODEL ?? "gpt-4o-mini-tts";
const ttsVoice = process.env.OPENAI_TTS_VOICE ?? "alloy";

// Text-to-speech for the hands-free voice agent. Takes a line to say, returns
// mp3 audio the client plays before it re-opens the mic.
export async function POST(request: Request) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return NextResponse.json({ error: "Voice output is not configured" }, { status: 503 });

  const body = (await request.json().catch(() => ({}))) as { text?: string };
  const text = String(body.text ?? "").trim().slice(0, 600);
  if (!text) return NextResponse.json({ error: "Nothing to say" }, { status: 400 });

  const response = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: ttsModel,
      voice: ttsVoice,
      input: text,
      response_format: "mp3",
      instructions: "Warm, concise shopping concierge. Natural, friendly, unhurried. Always speak in English.",
    }),
    cache: "no-store",
  });

  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    return NextResponse.json({ error: detail.error?.message ?? "Could not generate speech" }, { status: response.status });
  }

  return new Response(response.body, {
    headers: { "content-type": "audio/mpeg", "cache-control": "no-store" },
  });
}
