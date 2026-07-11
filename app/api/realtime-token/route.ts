import { NextResponse } from "next/server";

export async function POST() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return NextResponse.json({ error: "OPENAI_API_KEY is not configured", code: "missing_openai_key" }, { status: 503 });
  }

  const response = await fetch("https://api.openai.com/v1/realtime/client_secrets", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      session: {
        type: "realtime",
        model: process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-2.1-mini",
        output_modalities: ["audio"],
        instructions: "You are Parcel, a concise shopping concierge. Never invent product data. Never request card numbers, CVV, passwords, OTPs, or 3DS codes. A purchase contract must already be visible before confirmation. Call confirm_purchase only when the buyer clearly says the exact words 'confirm purchase' or 'I confirm this purchase'. Never infer confirmation from yes, okay, sounds good, or buy it.",
        audio: {
          input: {
            transcription: { model: "gpt-4o-mini-transcribe", language: "en" },
            turn_detection: {
              type: "semantic_vad",
              eagerness: "medium",
              create_response: true,
              interrupt_response: true,
            },
          },
          output: { voice: "marin" },
        },
        tools: [
          {
            type: "function",
            name: "search_products",
            description: "Search live products matching the buyer's request. Use product facts only from the returned result.",
            parameters: {
              type: "object",
              properties: { query: { type: "string", description: "Complete shopping request including constraints" } },
              required: ["query"],
            },
          },
          {
            type: "function",
            name: "select_offer",
            description: "Pin one visible offer by its one-based position after search results are shown.",
            parameters: {
              type: "object",
              properties: { position: { type: "integer", minimum: 1, maximum: 12 } },
              required: ["position"],
            },
          },
          {
            type: "function",
            name: "confirm_purchase",
            description: "Confirm the currently visible exact purchase contract. Call only after the buyer explicitly says 'confirm purchase' or 'I confirm this purchase'. Takes no arguments.",
            parameters: {
              type: "object",
              properties: {},
              additionalProperties: false,
            },
          },
        ],
        tool_choice: "auto",
      },
    }),
  });

  const data = await response.json();
  if (!response.ok) return NextResponse.json({ error: data?.error?.message ?? "Could not create a Realtime client secret" }, { status: response.status });
  return NextResponse.json(
    { value: data.value, model: process.env.OPENAI_REALTIME_MODEL ?? "gpt-realtime-2.1-mini" },
    { headers: { "cache-control": "no-store" } },
  );
}
