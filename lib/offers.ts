import { mockOffers } from "./mock-products";
import { getProduct, lookupCatalog, normalizeSearchResults } from "./shopify";
import type { Offer, SelectedOption } from "./types";

export class OfferResolutionError extends Error {
  constructor(message: string, public readonly status = 422) {
    super(message);
  }
}

function cleanSelections(selected: SelectedOption[]) {
  return selected
    .filter((option) => typeof option.name === "string" && typeof option.label === "string")
    .map((option) => ({ name: option.name.trim(), label: option.label.trim() }))
    .filter((option) => option.name.length > 0 && option.label.length > 0)
    .slice(0, 8);
}

function selectionSatisfied(offer: Offer, selected: SelectedOption[]) {
  return selected.every((selection) =>
    offer.selectedOptions.some(
      (option) => option.name.toLowerCase() === selection.name.toLowerCase() && option.label === selection.label,
    ),
  );
}

function resolveMockOffer(productId: string, selected: SelectedOption[]) {
  const offer = mockOffers.find((item) => item.productId === productId || item.offerId === productId);
  if (!offer) return null;

  const effective = offer.options.map((option) => {
    const requested = selected.find((selection) => selection.name.toLowerCase() === option.name.toLowerCase());
    const label = requested?.label ?? offer.selectedOptions.find((selection) => selection.name === option.name)?.label ?? option.values[0];
    if (!label || !option.values.includes(label)) {
      throw new OfferResolutionError(`${option.name} option is unavailable`, 409);
    }
    return { name: option.name, label };
  });

  return {
    ...offer,
    variantId: `${offer.variantId}:${effective.map((option) => option.label).join("/")}`,
    selectedOptions: effective,
    fetchedAt: new Date().toISOString(),
  } satisfies Offer;
}

export async function resolveFreshOffer(input: {
  productId: string;
  variantId?: string;
  selected?: SelectedOption[];
  country?: string;
}) {
  const selected = cleanSelections(input.selected ?? []);
  const country = input.country ?? "PL";
  const mock = resolveMockOffer(input.productId, selected);
  if (mock) return { offer: mock, mode: "demo" as const };

  if (process.env.SHOPIFY_ENABLE_LIVE !== "true") {
    throw new OfferResolutionError("Live catalog is disabled", 503);
  }

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const result = await getProduct(input.productId, selected, country);
      const offer = normalizeSearchResults(result, selected)[0];
      if (offer && selectionSatisfied(offer, selected)) return { offer, mode: "live" as const };
    } catch (error) {
      lastError = error;
    }
  }

  if (input.variantId) {
    try {
      const result = await lookupCatalog([input.variantId], country);
      const offer = normalizeSearchResults(result, selected)[0];
      if (offer && selectionSatisfied(offer, selected)) return { offer, mode: "live" as const };
      if (offer) throw new OfferResolutionError("Selected variant could not be verified. Choose an available option and retry.", 409);
    } catch (error) {
      if (error instanceof OfferResolutionError) throw error;
      lastError = error;
    }
  }

  console.error("Fresh offer resolution failed", lastError);
  throw new OfferResolutionError("Product or selected variant is no longer available", 409);
}
