# Design: vibe-teacher

The locked system. Every Hallmark run reads this first and pages share it. Change it on purpose; the file is the rule.
Working rules for people and agents are in `AGENT.md` ("화면과 한국어 설명"); this file only pins the look.

## System
- Genre: modern-minimal
- Shape of the first page: app screen (the sign-in and start screens set it; every other screen follows)
- Theme: brand (vibe: "hairline workbench, calm, technical, Korean UI")
- Axes: light/grotesk-sans/cool · posture: Restrained
- Surfaces, in order: whitespace, a 1px hairline, a tinted well (`--surface`) for quoted or copied material. The white panel (`--panel`) is for the top bar, controls and floating layers (dialogs, popovers, the docked help panel). No boxed cards in page content, no card inside a card.
- State is a small square soft tag (`.pill-green|red|yellow|blue`); categories, tool names and counts are plain muted text.
- Repeated items are tables (horizontal rules only) or ruled rows, never a grid of cards.
- Signature: the readiness track (`.path`, square nodes on one line that fills to where you stand). The same square node marks order and progress elsewhere (work in progress, first steps in the guide). It is never decoration.

## Tokens
`web/src/styles/app.css` is the source of truth (light in `:root`, dark in `:root[data-theme="dark"]`). The roles:
```css
:root {
  --bg: #f5f7fb;  --surface: #edf1f7;  --surface-hover: #e4eaf4;  --panel: #ffffff;
  --text: #202a3b;  --muted: #53627a;  --border: #d3dce9;  --control-border: #8290a8;
  --accent: #3155be;  --accent-hover: #25439e;  --on-accent: #ffffff;  --accent-soft: #e9efff;
  --green: #186749;  --red: #b52e3b;  --yellow: #82550e;  /* each with a -soft tint */
  --sans: system sans with Noto Sans KR;  --mono: system mono;
  --radius-control: 6px;  --radius-well: 6px;  --radius-overlay: 8px;  --radius-node: 2px;
  --rule-hair: 1px;  --rule-track: 2px;  --shadow-overlay: floating layers only;
}
```
Spacing is `--space-3xs … --space-3xl` (2, 4, 8, 12, 16, 24, 40, 64, 96px). Type is `rem` on the reader's own `--ui-font-size` (13 to 18px) with a 1.2 scale, `--text-lg … --text-4xl`. Density (`--control-height`, `--row-pad`, `--block-gap`) follows the display setting. One container, `--content-max: 1100px`; the session analysis document uses `--content-wide`.

## Controls
- Primary: accent fill, white text · 6px radius · 32px (44px comfortable or on touch)
- Secondary: white fill, `--control-border` outline · same radius and height
- Links and quiet actions: accent text, underline on hover
- Focus: 3px accent outline, offset 3px, on every interactive element

## Motion
- Character: still; colour and a 1px press only, 120 to 220ms; nothing moves under reduced motion.

## Exports
The token block in `web/src/styles/app.css`. Area stylesheets (`entry`, `browse`, `session`, `learn`, `repo`, `admin`) read it and add no colours, fonts or raw spacing of their own.
