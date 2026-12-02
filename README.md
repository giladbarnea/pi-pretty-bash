![Brushed matte charcoal anodized aluminum slats in staggered tiers catching muted steel-blue, warm ochre, and quiet sage light along thin beveled edges](assets/banner.jpg)

<div align="center">

# Pretty Bash

> **Readable, grammar-colored Bash — formatted on the fly and built for long sessions.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-pretty-bash.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-bash)
[![npm downloads](https://shieldcn.dev/npm/dm/%40giladbarnea%2Fpi-pretty-bash.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-bash)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/pi-pretty-bash.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/pi-pretty-bash/actions/workflows/test.yml)
[![Pi 1.5 and 1.6](https://shieldcn.dev/badge/Pi-1.5_%7C_1.6.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![shfmt bundled](https://shieldcn.dev/badge/shfmt-bundled.svg?variant=secondary)](https://github.com/mvdan/sh)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/pi-pretty-bash.svg?variant=secondary)](LICENSE)

A drop-in Bash renderer for [Pi](https://github.com/earendil-works/pi) — zero config, zero system binaries, and zero changes to what runs.

</div>

![Pretty Bash rendering a short command with syntax-colored JSON output followed by a multiline Python heredoc with Bash and Python colors in numbered transparent boxes](assets/hero-bash.png)

*Short commands stay one line with colored JSON results; multiline calls and labelled heredocs get numbered, transparent boxes.*

---

## Install

```sh
pi install npm:@giladbarnea/pi-pretty-bash
```

Pi 1.5.x & 1.6.x · no system `shfmt` needed · zero config · reload with `/reload`.

---

## Cramped one-liners become readable Bash

Agents cram chains, subshells, and loops onto one dense line. Pretty Bash formats them into indented, numbered code on screen — without touching what executes.

![Auto-formatted display turning a cramped semicolon-chained command into indented numbered Bash, and a collapsed 15-line script keeping both ends of input and tail of output](assets/format-and-collapse.png)

*Dense commands unwrap cleanly on screen; `Ctrl+O` collapses and expands both boxes together.*

- **Display-only formatting:** your shell runs the exact command the agent wrote; model context stays unchanged.
- **Zero setup:** `shfmt` ships in WASM — nothing to install.
- **Streams without breaking:** half-typed or invalid Bash stays readable as written, then snaps into shape once valid.
- **Both boxes fold cleanly:** long commands keep first 5 + last 5 lines; long outputs keep the last 10 visual lines.

---

## Real Bash grammar & polyglot heredocs

Regex highlighters guess and misfire. Pretty Bash parses real Bash syntax in your active Pi theme — and highlights embedded scripts while they still stream in.

- **Understands structure:** commands, subcommands (`git fetch`), flags, launchers (`sudo`, `env`), redirections, globs, and variables each get distinct roles.
- **Live polyglot heredocs:** quoted labels (`<<'PY'`, `<<'JS'`, `<<'TS'`, `<<'JSON'`, `<<'DIFF'`, `<<'RUBY'`) color their body live, before the terminator arrives.
- **Unfazed by tricky bodies:** lines like `JSON.stringify(...)` inside `'JS'` or tab-indented `<<-` terminators never break highlighting.
- **Matches your terminal:** zero hardcoded colors, transparent boxes, and instant recoloring on theme switches.

---

## Clear results at a glance

![Three rendered states: failed command with exit code promoted to caption alongside a quiet no-output command, truncated output with returned and total sizes plus full output path, and a 52-column narrow pane wrapping cleanly](assets/results-and-states.png)

*Exit codes, truncation sizes, and quiet successes stay scannable — even in narrow tmux splits.*

- **Honest status:** live timer while running, `✓` on success, and `✗` exit/timeout/aborted from Pi's error flag — never fooled by printed text.
- **Colored JSON output:** complete JSON results get theme-native colors automatically, without reformatting.
- **No wasted space:** empty output folds to one quiet line (`✓ · 0.2s · no output`); truncated results show `returned / total` size and the full-output path.
- **Fits narrow panes:** headers shed details gracefully and long commands wrap without losing their end — even with wide Unicode or emoji.

---

## Built for long, messy sessions

A tool renderer runs on every frame of every session. Pretty Bash stays invisible because the hard parts are handled underneath:

- **Zero lag in long sessions:** each call is formatted and highlighted once — a 200-call transcript does **0 formats and 0 parses per frame**.
- **Never freezes on huge input:** work caps keep massive or deeply nested commands responsive, degrading cleanly to complete plain text.
- **Safe against hostile output:** strips untrusted ANSI escapes, cursor moves, title changes, and clipboard sequences before coloring.
- **Clean reloads, no leaks:** reuses its WASM grammar across `/reload` and clears every timer on finish, abort, or shutdown.
- **Doesn't hijack Bash:** registers as a renderer only, so extensions customizing Bash execution or output limits keep working.

---

## Under the hood

### Highlighting & budgets

- **Parsers:** bundled `tree-sitter-bash` (WASM, extended `nvim-treesitter` query) + bundled `shfmt` (`@dprint/shfmt`) — no native builds.
- **Heredoc labels:** `'PY'`, `'PYTHON'`, `'PYEOF'`, `'JS'`, `'JAVASCRIPT'`, `'NODE'`, `'JXA'`, `'TS'`, `'JSON'`, `'PATCH'`, `'DIFF'`, `'RUBY'`. Other labels like `'EOF'` stay Bash strings.
- **Safety cutoffs:** commands > 16 KiB stay plain; heredoc bodies > 4 KiB per call stay Bash strings; JSON colors up to 200 KiB. Model data is never altered.

### Compatibility

- Supports **Pi 1.5.x & 1.6.x** (CI-tested on both).
- Uses `registerToolRenderer()` without replacing Bash parameters or execution. Load `pi-pretty-bash` first if another extension also draws Bash.

### Works well with

- [`pi-pretty-codemode`](https://github.com/giladbarnea/pi-pretty-codemode) — reuses this tree-sitter highlighter for nested Code Mode calls.
- [`@giladbarnea/pi-custom-footer`](https://github.com/giladbarnea/custom-footer) — live context, prompt cache, cost, and loaded skills around Pi's editor.
- [`@giladbarnea/pi-simple-team`](https://github.com/giladbarnea/pi-simple-team) — flat, live multi-agent teams in Pi.

---

## Development

```sh
npm ci --ignore-scripts
npm test
node bench/redraw.mjs
```

106 offline tests cover formatting, tree-sitter & streaming heredocs, 1–120 column layouts, transparency, sanitization, 200-call redraw caching, and `/reload` WASM reuse.

## License

[MIT](LICENSE) · Bundled grammar notices in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
