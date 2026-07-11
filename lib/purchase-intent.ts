// Conservative natural-language purchase intent. A positive match only opens
// the confirmation sheet; checkout still requires an explicit second click.
export function isPurchaseIntent(value: string) {
  const raw = value.trim().toLowerCase();
  if (raw.includes("?")) return false;
  const normalized = raw.replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  if (!normalized) return false;

  // Questions about purchasing are product Q&A, not purchase authorization.
  if (/^(how|where|can|could|is|are|does|do|what|why|which|should|would|will)\b/.test(normalized)) {
    return false;
  }
  if (/\b(buy|purchase|order|checkout|pay for|complete the purchase)\b/.test(normalized)) {
    return true;
  }
  return [
    /\b(i want|i d like|i would like|i ll take|i will take)\s+(it|this|that|this one|that one|the item|the product)\b/,
    /\b(get|grab|take|choose|pick)\s+(it|this|that|this one|that one|the item|the product)(?:\s+for me)?\b/,
    /\b(?:go|let s go)\s+with\s+(it|this|that|this one|that one)\b/,
    /\b(?:add|put)\s+(it|this|that|this one|that one)\s+(?:in|into|to)\s+(?:my\s+)?cart\b/,
    /\b(?:this|that)\s+is\s+the\s+one\b/,
    /\b(make it mine|sold)\b/,
  ].some((pattern) => pattern.test(normalized));
}
