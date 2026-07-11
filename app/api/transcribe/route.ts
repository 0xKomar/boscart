import { NextResponse } from "next/server";

export async function POST(request: Request) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return NextResponse.json({ error: "Voice transcription is not configured" }, { status: 503 });
  const input = await request.formData().catch(() => null);
  const audio = input?.get("audio");
  if (!(audio instanceof File) || audio.size === 0) {
    return NextResponse.json({ error: "Audio recording is required" }, { status: 400 });
  }
  if (audio.size > 10 * 1024 * 1024) {
    return NextResponse.json({ error: "Recording is too large" }, { status: 413 });
  }
  const form = new FormData();
  form.append("file", audio, audio.name || "dictation.webm");
  form.append("model", "gpt-4o-mini-transcribe");
  form.append("language", "en");
  const response = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  const payload = (await response.json()) as { text?: string; error?: { message?: string } };
  if (!response.ok || payload.error) {
    return NextResponse.json({ error: payload.error?.message ?? "Could not transcribe recording" }, { status: response.status });
  }
  return NextResponse.json({ text: payload.text?.trim() ?? "" });
}
