# Carom

Carom is a neon top-down paddle duel for the browser. It includes Solo and Versus modes, spin-driven shot shaping, fixed obstacles, synthesized audio, and a deterministic `window.__carom` debug API.

## Install

```bash
npm ci
```

## Development

```bash
npm run dev
```

## Production build

```bash
npm run build
```

The static site is emitted to `dist/`.

## Controls

- Menus: `W` / `S` or `Up` / `Down` to move, `Enter` or `Space` to confirm, `Esc` to go back
- Solo: left paddle with `W` / `S` or `Up` / `Down`
- Versus: left paddle with `W` / `S`, right paddle with `Up` / `Down`
- Pause: `Esc` or `P`
- Mute: `M`
- Debug overlay: backtick `` ` ``

## Proof artifacts

```bash
npm run proof
```

That script rebuilds the app if needed, serves `dist/`, and refreshes the required screenshots and rally clip in `proof/`.
