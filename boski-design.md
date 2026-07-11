# Boski.ai design context

> Current-state design reference for rebuilding or extending the public landing page at [boski.ai](https://www.boski.ai/). Observed live on 2026-07-11 at 1280×720 (DPR 2) and 390×844.

## Design thesis

Boski presents an autonomous AI agent as a familiar, optimistic companion rather than a futuristic machine. The page begins in a bright blue sky with clouds, a centered white wordmark, oversized white typography, and a phone UI. It then drops into a quiet white editorial layout: four image-led reasons to believe, a simple careers CTA, and a restrained footer.

The visual language is intentionally friendly and low-friction: humanist display type, generous whitespace, rounded image corners, soft shadows, a pill CTA, and product imagery that borrows from iOS notifications and chat bubbles. The brand signal is warmth, memory, and everyday usefulness—not technical spectacle.

## Core tokens

### Color

```css
:root {
  --boski-hero-chrome-bg: #4492e9;
  --boski-page-bg: #fff;
  --boski-ink: #101113;
  --boski-neutral-500: #737373; /* rendered as neutral-500 */
  --boski-sky-600: #0084cc;     /* rendered as sky-600 */
  --boski-neutral-950: #0a0a0a;
}

.landing-page-shell {
  background: linear-gradient(
    to bottom,
    #4492e9 0,
    #4492e9 100svh,
    #fff 100svh,
    #fff 100%
  );
}
```

- Primary atmosphere: sky blue `#4492e9` with natural cloud photography.
- Page canvas: white.
- Main dark text: custom `#101113` for section headings; neutral-950 for CTA/feature headings.
- Secondary text: neutral-500.
- Hero CTA: white pill with sky-600 text and a large soft shadow.
- Careers CTA: neutral-950 pill with white text.
- Texture: `boski-grain.webp` at `opacity: .1` with `mix-blend-mode: soft-light`.
- The only observed CSS gradients are the blue-to-white shell gradient and the white fade at the bottom of the hero cloud field.

### Typography

Landing-page computed styles use the custom `boskiSans` family, backed by PP Neue Montreal assets:

| Weight | Source asset |
|---:|---|
| 300 | `PPNeueMontreal_Light` |
| 400 | `PPNeueMontreal_Regular` |
| 600 | `PPNeueMontreal_Semibold` |
| 800 | `PPNeueMontreal_Extrabold` |

Fallback: `boskiSans Fallback` (Arial with metric overrides), then system sans-serif. Inter is also bundled in the global CSS, but the landing page’s observed computed styles resolve to `boskiSans`.

| Role | Desktop | Mobile | Weight | Color |
|---|---:|---:|---:|---|
| Hero H1 | 60/60 px | 48/48 px | 600 | white |
| Hero body | 30/36 px | 20/28 px | 400 | white |
| Section H2 | 48/60 px | responsive | 600 | `#101113` |
| Feature H3 | 48/60 px | responsive | 800 | neutral-950 |
| Feature body | 20/32.5 px | responsive | 400 | neutral-500 |
| Footer | 14/24 px | 14/24 px | 400/600 | neutral-500/950 |

Tracking is normal throughout. The scale and weight contrast do the expressive work; there is no condensed display face or decorative italic treatment.

## Page anatomy

### 1. Hero / product promise

- Full-width `#top` section; desktop observed height ~1,588 px.
- Header is absolute and centered with the white Boski logo, approximately 36 px high.
- Centered hero content starts around 272 px from the page top on desktop.
- H1: “An AI agent that wants you to win”.
- Supporting line: “Boski is your smartest friend, working tirelessly on your biggest goals and toughest challenges.”
- CTA: “Get early access”, 56 px high, 186 px wide on desktop, full-width with 16 px side margins on mobile.
- Product proof: transparent phone chat image below the CTA.
- Hero art uses a tall cloud field plus grain overlay; a white fade blends the cloud scene into the following white section.

Mobile uses the same hierarchy but keeps the oversized attitude: the phone image becomes `w-screen max-w-none` and receives `scale-125`, producing a 488 px rendered width inside a 390 px viewport and a controlled horizontal bleed.

### 2. Why Boski / proof grid

- White canvas, max-width 6xl container.
- Desktop container: 1,152 px wide with 64 px page inset; inner padding 32 px at large breakpoints.
- Four alternating image/text articles, each 448 px high on desktop, in a two-column grid with 64 px column gap and 32 px row gap.
- Copy is left-aligned and intentionally short; images carry the emotional and product detail.
- Mobile stacks the grid with 24 px side padding and a 32 px gap. Observed article heights: 557, 622, 557, and 590 px.

Content sequence:

1. “Messages and calls you first” — call / notification imagery.
2. “Works on your goals in the background” — proactive task completion imagery.
3. “Available everywhere” — WhatsApp, iMessage, Telegram, app, and computer icon collage.
4. “Gets to know you like a best friend” — memory / familiarity imagery.

### 3. Careers CTA

The careers section removes decoration and returns to typographic confidence: “Build Boski with us” plus a single black “Join us” pill. On desktop the section occupies ~864 px; on mobile it compresses to ~456 px.

### 4. Footer

Desktop footer is a compact three-column grid for Company, Social, and Legal, with the black logo at the left and copyright below. Mobile stacks the columns with 40 px gaps. Links use neutral-500 and transition to sky-600 on hover.

## Image and asset inventory

Observed image sources and their intended role:

| Asset | Role |
|---|---|
| `/brand/logo/boski-logo-white.svg` | White header mark on blue hero |
| `/brand/logo/boski-logo-black.svg` | Black footer mark on white canvas |
| `/brand/brandmark/boski-brandmark-black.svg` | Favicon / brandmark |
| `/brand/boski-app-icon.png` | App icon / favicon support |
| `/brand/boski-social-preview.png` | Social card: white Boski logo over blue sky/clouds |
| `/brand/boski-hero-clouds-tall.webp` | Tall hero sky/cloud backdrop |
| `/brand/boski-grain.webp` | Low-opacity soft-light grain texture |
| `/brand/boski-chat-screenshot.webp` | Transparent iPhone chat proof |
| `/brand/why-boski-call.webp` | Feature image: proactive messages/calls |
| `/brand/why-boski-work.webp` | Feature image: background work |
| `/brand/why-boski-everywhere.webp` | Feature image: cross-channel availability |
| `/brand/why-boski-friend.webp` | Feature image: familiarity / memory |
| `/brand/boski-landing-clouds.webp` | Lower-page cloud scene behind the careers/footer transition |

Observed visual treatment:

- Product imagery is square-ish, rounded, and used as an editorial crop rather than a card with UI chrome.
- The chat screenshot is transparent and carries its own phone frame; it is scaled as a hero object rather than placed in a bordered device mockup.
- Feature imagery combines blue sky/clouds with large icon or message motifs; it feels like a playful product collage.
- There are no people, stock-office scenes, or dark-tech illustrations in the landing page.

## Motion and interaction

### Observed behavior

- No non-`none` CSS animations were attached to the observed landing-page elements.
- No scroll-reveal, parallax, or continuous cloud/phone movement was visible in the captured state.
- The page ships generic Tailwind keyframes (`spin`, `pulse`, `enter`, `exit`, `tw-shimmer`), but none were applied to the landing page at inspection time.
- `.shimmer` has a `prefers-reduced-motion: reduce` fallback in the global stylesheet, but the landing page does not use that utility.

### Transition rules

- Primary CTAs and footer links use `transition duration-150` (150 ms, cubic-bezier `0.4, 0, 0.2, 1`) across color, background, border, opacity, shadow, transform, and related properties.
- “Join us” changes from neutral-950 to neutral-800 on hover and exposes a 2 px focus outline with 4 px offset.
- Footer links change from neutral-500 to sky-600 on hover.
- “Get early access” has a white pill, sky-600 text, and the same transition utility; its implementation does not expose a dedicated hover class in the observed class list.

Motion direction for a recreation should remain calm and optional: preserve the static composition first, then add only short interaction feedback or subtle scroll-linked atmosphere if the product brief explicitly calls for it.

## Responsive rules

- Desktop breakpoint behavior switches the proof grid to two columns at `lg` with a 64 px gap.
- Mobile uses 16 px hero side padding, 24 px proof-section side padding, full-width CTA, stacked articles, and a 125% phone scale.
- Desktop hero body max-width is ~768 px; H1 max-width is ~1,024 px.
- The mobile content path is ~4,985 px tall versus ~5,218 px at the inspected 1280 px width.
- Preserve the intentional bleed of the phone image on mobile; do not “fix” it into a contained card.

## Accessibility and implementation notes

- The phone image has the accessible alt text “Boski chat shown inside an iPhone”.
- The logo and feature art are currently emitted with empty alt attributes; this is reasonable when adjacent copy carries the meaning, but recreate with explicit decorative intent and verify the final semantics.
- “Get early access” links externally to a WhatsApp invite: `https://chat.whatsapp.com/FNEYocFhTDJ5SGfugeUT4n`.
- Footer includes Careers, Contact, X, LinkedIn, Instagram, TikTok, Privacy Policy, and Terms of Service.
- The page uses Next.js static assets and Tailwind-style utility classes. Preserve the semantic structure (`main`, `section`, `article`, `footer`) and the current heading order.

## Rebuild checklist

- [ ] Load PP Neue Montreal Light, Regular, Semibold, and Extrabold under `boskiSans`.
- [ ] Set `#4492e9` as the hero chrome and use the blue-to-white `100svh` shell gradient.
- [ ] Layer tall cloud art, grain texture, white cloud fade, logo, type, CTA, and transparent phone image in that order.
- [ ] Use the exact heading scale and normal tracking; do not substitute a generic geometric sans.
- [ ] Recreate the alternating two-column proof grid and four named feature images.
- [ ] Keep image corners, cloud palette, and soft shadow treatment consistent.
- [ ] Implement 150 ms CTA/link transitions and focus states; do not invent a heavy animation system.
- [ ] Test at 390×844 and a large desktop viewport before shipping.

## Source and confidence

- Source: [https://www.boski.ai/](https://www.boski.ai/)
- Evidence: live DOM snapshot, computed CSS, CSS `@font-face` / `@keyframes` rules, loaded asset inventory, and screenshots at the viewports above.
- Confidence: high for visible structure, typography, asset names, and current computed styles; medium for behaviors not triggered during a static inspection (hover microstates, connection-dependent media, and future content changes).
