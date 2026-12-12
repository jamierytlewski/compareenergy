---
name: CompareEnergy
description: Household solar, battery, smart meter, and HVAC telemetry workstation pairing Swiss electrical grid wayfinding with calibrated Tron aesthetics.
colors:
  program-cyan-dark: '#00d8ff'
  program-cyan-light: '#0284c7'
  program-cyan-ink-dark: '#03131e'
  program-cyan-text-dark: '#22d3ee'
  program-cyan-text-light: '#0369a1'
  clu-amber-dark: '#f59e0b'
  clu-amber-light: '#b45309'
  iso-emerald-dark: '#10b981'
  iso-emerald-light: '#047857'
  siren-coral-dark: '#fb7185'
  siren-coral-light: '#be123c'
  grid-obsidian: '#050911'
  grid-panel-dark: '#0a1220'
  grid-subtle-dark: '#0e192b'
  grid-elevated-dark: '#13223a'
  grid-hairline-dark: '#1b314f'
  grid-hairline-strong-dark: '#2a4e7a'
  grid-ink-dark: '#ecf8ff'
  grid-ink-muted-dark: '#8ba7c4'
  daylight-blueprint: '#f2f7fb'
  daylight-panel: '#ffffff'
  daylight-subtle: '#ebf3f9'
  daylight-hairline: '#c7d8e8'
  daylight-hairline-strong: '#8eb0ce'
  daylight-ink: '#061322'
  daylight-ink-muted: '#3c5570'
typography:
  display:
    fontFamily: "'Chakra Petch', sans-serif"
    fontSize: '2rem'
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: '-0.015em'
  headline:
    fontFamily: "'Chakra Petch', sans-serif"
    fontSize: '1.125rem'
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: '-0.01em'
  title:
    fontFamily: "'Chakra Petch', sans-serif"
    fontSize: '0.9375rem'
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: '0em'
  body:
    fontFamily: "'Figtree', sans-serif"
    fontSize: '0.875rem'
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: '0em'
  label:
    fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: '0.6875rem'
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: '0.06em'
rounded:
  sm: '2px'
  md: '4px'
  lg: '6px'
spacing:
  xs: '4px'
  sm: '8px'
  md: '16px'
  lg: '24px'
  xl: '32px'
components:
  button-primary:
    backgroundColor: '{colors.program-cyan-dark}'
    textColor: '{colors.program-cyan-ink-dark}'
    rounded: '{rounded.sm}'
    padding: '8px 15px'
  button-secondary:
    backgroundColor: '{colors.grid-panel-dark}'
    textColor: '{colors.grid-ink-dark}'
    rounded: '{rounded.sm}'
    padding: '8px 15px'
  button-danger:
    backgroundColor: '{colors.grid-panel-dark}'
    textColor: '{colors.siren-coral-dark}'
    rounded: '{rounded.sm}'
    padding: '6px 11px'
  panel-card:
    backgroundColor: '{colors.grid-panel-dark}'
    textColor: '{colors.grid-ink-dark}'
    rounded: '{rounded.md}'
    padding: '20px'
  input-field:
    backgroundColor: '{colors.grid-panel-dark}'
    textColor: '{colors.grid-ink-dark}'
    rounded: '{rounded.sm}'
    padding: '8px 12px'
  badge-route:
    backgroundColor: '{colors.grid-subtle-dark}'
    textColor: '{colors.program-cyan-text-dark}'
    rounded: '{rounded.sm}'
    padding: '3px 9px'
---

# Design System: CompareEnergy

## Overview

**Creative North Star: "The ENCOM Grid Terminal"**

CompareEnergy fuses Swiss electrical and transit wayfinding discipline with a calibrated Tron telemetry aesthetic. Instead of decorative neon bloom or heavy chrome boxes, the interface operates as an architectural circuit diagram: crisp 1px structural hairlines divide a flat tonal canvas, geometric corners frame high-density energy figures, and four color-coded signal routes keep Utility Grid, Enphase Solar, Tesla Powerwall Storage, and Ecobee HVAC telemetry unmistakably distinct at a glance.

Both dark and light themes are first-class citizens bound together through native CSS `color-scheme: light dark` and `light-dark()` tokens. **"The Grid"** sets deep obsidian circuit surfaces against high-luminance ice cyan ink and electric cyan primary controls, while **"ENCOM Daylight Blueprint"** shifts to cool ceramic blueprint paper with darkened high-contrast azure, amber, emerald, and crimson traces for sunny daytime inspection.

**Key Characteristics:**

- Orthogonal 32px hairline coordinate canvas paired with flat, sharp-edged telemetry panels (`2px` and `4px` corners).
- Color-blind-safe four-route signal assignment anchored by text labels, square geometric route dots, and tabular numerals.
- Zero blurred neon shadows, zero decorative kickers above headings, and zero emoji UI icons across navigation, tables, or drawers.
- Native top-layer `<dialog>` drawers and modals, container-query responsive tables, and View Transitions between workspace routes.

## Colors

A technical high-contrast dual palette calibrated for strict WCAG AA legibility across dark obsidian circuit boards and cool daylight blueprints.

### Primary

- **Program Cyan** (`#00d8ff` dark fill with `#03131e` dark ink / `#0284c7` light fill with `#ffffff` ink): Primary actions, active route indicators, focus rings, caret, and the UtilityAPI Smart Meter energy trace (`#22d3ee` dark / `#0369a1` light).

### Secondary

- **Enphase Teal** (`#2dd4bf` dark / `#0f766e` light): Enphase badges and production charts, distinct from Tesla red.
- **CLU Amber** (`#f59e0b` dark / `#b45309` light): Solar route indicators, summer Time-of-Use rates, and non-destructive caution badges.

### Tertiary

- **ISO Emerald** (`#10b981` dark / `#047857` light) & **Siren Coral** (`#fb7185` dark / `#be123c` light): ISO Emerald signals Tesla Powerwall storage, grid exports, and cumulative savings; Siren Coral flags Ecobee HVAC runtime heat loads, high-import intervals, alerts, and destructive actions.

### Neutral

- **Grid Obsidian** (`#050911` dark ground) & **Daylight Blueprint** (`#f2f7fb` light ground): Canvas foundations textured only by subtle 32px orthogonal hairline rules.
- **Panel Surface** (`#0a1220` dark / `#ffffff` light) & **Subtle Recessed Surface** (`#0e192b` dark / `#ebf3f9` light): Panel bodies, table headers, and alternating control containers.
- **Hairline Borders** (`#1b314f` resting and `#2a4e7a` strong dark / `#c7d8e8` resting and `#8eb0ce` strong light): Crisp 1px circuit partitions replacing ambient drop shadows.
- **Ink Scale** (`#ecf8ff` primary, `#8ba7c4` muted dark / `#061322` primary, `#3c5570` muted light): High-clarity typography without gray haze.

### Named Rules

**The Signal-Over-Glow Rule.** Energy route colors carry semantic meaning only (Grid Cyan, Solar Amber, Battery Emerald, HVAC Coral). Never add fuzzy neon box-shadow halos behind text, borders, or charts.
**The Paired Contrast Rule.** Every interactive fill and text token switches explicitly through `light-dark()` with media-query fallbacks so Cyan primary buttons use dark `#03131e` text on obsidian screens and pure `#ffffff` text on azure daylight buttons.

## Typography

**Display Font:** Chakra Petch (fallback: `sans-serif`)
**Body Font:** Figtree (fallback: `sans-serif`)
**Label/Mono Font:** JetBrains Mono (fallback: `ui-monospace, SFMono-Regular, Menlo, monospace`)

**Character:** Architectural chamfers in `Chakra Petch` give route headers and the masthead wordmark unmistakable hardware-console precision, while `Figtree` maintains effortless long-form readability in settings and tables and `JetBrains Mono` enforces rigid `tabular-nums` alignment across kWh and USD columns.

### Hierarchy

- **Display** (700 weight, `clamp(1.5rem, 2.2vw, 2rem)`, line-height 1.15, `-0.015em` tracking): Top-of-page route titles paired directly with a single-line subtitle.
- **Headline** (600 weight, `1.125rem`, line-height 1.25): Major workspace panel titles and modal/drawer headings.
- **Title** (600 weight, `0.9375rem`, line-height 1.3): Sub-card and integration card headers.
- **Body** (400–600 weight, `0.875rem`, line-height 1.45): Descriptions, form labels (`0.75rem`, 600 weight), and alerts.
- **Label / Telemetry Mono** (`JetBrains Mono`, `0.6875rem`–`1.625rem`, tabular figures): KPI metrics, dates, site IDs, charge rates, and SSE stream logs.

### Named Rules

**The Zero-Eyebrow Rule.** Page headings sit cleanly at the top of the header rail without uppercase kicker/eyebrow labels stacked above the `<h1>`.

## Layout

Pages open beneath a sticky `56px` shell header (`#main-content` target with programmatic focus restoration after View Transitions). Standard multi-panel dashboards use a max-width `80rem` (`1280px`) container with `24px` vertical spacing, while focused configuration and OAuth flows narrow to `56rem` (`896px`). Mobile viewports collapse primary navigation into a native top-layer drawer while keeping the header compact (`CompareEnergy` title, theme icon toggle, `Ask AI` trigger, and menu button) with zero horizontal overflow at `390px`.

## Elevation & Depth

Surfaces are flat by default (`box-shadow: none`). Separation comes from 1px structural hairlines (`--color-border`) and stepped tonal fills (`ground` -> `surface-subtle` -> `surface`). Only modal dialogs and slide-over drawers promoted to the browser top layer carry a calibrated scrim (`backdrop-filter: blur(3px)`) and deep ambient elevation shadow (`0 24px 64px -20px var(--color-scrim)`) to anchor focus above inert page content.

### Named Rules

**The Hairline Partition Rule.** Use a `1px` `gap` over a `--color-border` grid wrapper (`.gw-kpi-strip`) to create crisp architectural KPI ledgers without double borders or heavy drop shadows.

## Shapes

Architectural corners stay disciplined across the system: `2px` sharp radius (`--radius-sm`) for buttons, badges, inputs, and segmented controls; `4px` (`--radius-md`) for panels, KPI grids, alerts, and centered dialogs; and zero radius on full-height edge-docked slide-over drawers. Borders are strictly uniform `1px` perimeters—thick colored side stripes (`border-left > 1px`) are forbidden.

## Components

### Buttons

- **Shape:** Architectural rectangle (`2px` radius), whitespace-nowrap, `0.8125rem` 600-weight Figtree (`0.75rem` compact `.gw-btn-sm`).
- **Primary:** High-contrast `--color-accent` fill (`#00d8ff` dark / `#0284c7` light) with `--color-accent-ink`, shifting to `--color-accent-hover` on pointer hover.
- **Secondary / Ghost / Danger:** 1px `--color-border-strong` surface button, transparent ghost hover button, and `--color-status-danger-tint` outlined danger control.

### Badges & Route Tags

- **Style:** Rectangular `2px` perimeter badge (`1px` border + subtle tinted surface matching route hue) paired when appropriate with a `7px x 7px` square geometric route dot.
- **Variants:** `grid` (Cyan), `solar` (Amber), `battery` (Emerald), `hvac` (Coral), `ok`, `warn`, and `neutral`.

### Panels & KPI Matrices

- **Corner Style:** `4px` radius (`--radius-md`), clipped overflow.
- **Background & Border:** `--color-surface` body with a `--color-surface-subtle` header band divided by a `1px` `--color-border` bottom rule.
- **KPI Strip:** 4-column desktop grid collapsing to 2 columns (`>=640px`) and 1 column mobile with `1px` interstitial grid lines.

### Inputs / Fields

- **Style:** `1px` `--color-border-strong` border, `2px` radius, `--color-surface` fill, `36px` standard (`30px` `.gw-input-sm` / `.gw-select-sm`) height parity with action buttons, `accent-color` for native checkboxes/radios, progressive `appearance: base-select` branded picker styling, and `:user-invalid` / `:user-valid` feedback excluding range sliders.
- **Focus:** `2px` solid `--color-accent` outline (`2px` offset) and inner hairline border highlight on text controls.

### Navigation

- **Desktop Bar:** Sticky `56px` frosted header displaying a custom hexagonal geometric SVG mark + `CompareEnergy`, 5 concise primary routes with `aria-current="page"` bottom `2px` cyan indicators, 2-state theme toggle, `Ask AI` drawer button, and session status.
- **Mobile Drawer:** Native `<dialog closedby="any">` right-docked top-layer drawer (`100dvh`) with light-dismiss backdrop support across Chromium, Firefox, and Safari.
- **Route Loading:** A Program Cyan light cycle traces an orthogonal grid beside the live loading message. Reduced motion shows the completed trace without animation.

### Top-Layer Dialogs & Telemetry Tables

- **Modals & Drawers:** Native `<dialog closedby="any">` animated with `@starting-style`, `overlay`, separate `transition-behavior: allow-discrete`, `overscroll-behavior: contain` on `:modal` and `::backdrop`, and the Firefox discrete-display exit fallback probe.
- **Responsive Tables:** `.gw-table-wrap` establishes `container-type: inline-size` with keyboard-focusable region landmarks (`tabindex="0"`, `role="region"`), sticky `thead`, and `@container (width < 600px)` stacked `data-label` telemetry rows.

## Do's and Don'ts

### Do:

- **Do** declare `transition-behavior: allow-discrete` as its own CSS property outside the `transition` shorthand when animating `<dialog>` top-layer entry/exit.
- **Do** keep native `scrollbar-color` and default `scrollbar-width: auto` so all keyboard and pointer users retain accessible scrollbars.
- **Do** keep component classes inside `@layer components` in `src/app.css` so Tailwind v4 utility classes (`hidden`, `sm:inline-flex`, `w-auto`) always win cleanly.
- **Do** render crisp 16px–22px inline SVGs for icons and tabular monospace alignment for all kWh, cost, and timestamp columns.

### Don't:

- **Don't** add blurred neon `box-shadow` glows, gradient text fills, or glassmorphism cards floating over raw color blobs.
- **Don't** place uppercase eyebrow/kicker labels above `<h1>` headings or use Unicode emoji symbols as UI navigation icons.
- **Don't** clear an explicitly stored user `localStorage` `color-scheme` preference when the OS system theme changes.
- **Don't** apply `:user-invalid` or `:user-valid` outlines to `input[type="range"]`.
