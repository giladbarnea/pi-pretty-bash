![Flat dark transparent box containing balanced, indented syntax-colored Bash and diff token bars](screenshots/banner.png)

<div align="center">

# pi-pretty-bash

> **Bash tool calls should look like beautiful Bash.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-pretty-bash.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-bash)
[![npm downloads](https://shieldcn.dev/npm/dm/%40giladbarnea%2Fpi-pretty-bash.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-bash)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/pi-pretty-bash.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/pi-pretty-bash/actions/workflows/test.yml)
[![Pi 1.5 and 1.6](https://shieldcn.dev/badge/Pi-1.5_%7C_1.6.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![tree-sitter bash](https://shieldcn.dev/badge/tree_sitter-bash.svg?variant=secondary)](https://github.com/tree-sitter/tree-sitter-bash)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/pi-pretty-bash.svg?variant=secondary)](https://github.com/giladbarnea/pi-pretty-bash/blob/main/LICENSE)

Theme-native syntax highlighting, bundled `shfmt` formatting, and crisp result boxes for [Pi](https://github.com/earendil-works/pi)’s Bash tool — without touching execution.

</div>

![pi-pretty-bash rendering a compact one-line git command and a numbered multiline curl-and-jq pipeline with a syntax-colored JSON result box](screenshots/hero-bash.png)

*Short commands stay one colored line. Multiline calls open numbered boxes, and valid JSON highlights automatically.*

---

## Install

```sh
pi install npm:@giladbarnea/pi-pretty-bash
```

Pi 1.5.x & 1.6.x · bundled WASM (`shfmt` + `tree-sitter-bash`) · no system binaries · zero config.

---

## Polyglot heredocs

Regex highlighters paint embedded scripts as one flat string. Quote a heredoc delimiter to declare its language.

- **Supported labels:** `'PY'`, `'PYTHON'`, `'JS'`, `'TS'`, `'JSON'`, `'DIFF'`, `'PATCH'`, `'RUBY'` (and aliases) color via Pi’s own grammars.
- **Live while streaming:** bodies take their language colors before the closing delimiter arrives.
- **Tricky bodies intact:** lines like `JSON.stringify(...)` inside `'JS'` and tab-indented `<<-` terminators never break; `'EOF'` stays string-colored.

![Python and diff heredocs syntax-highlighted inside numbered Bash tool boxes](screenshots/heredoc-polyglot.png)

*`'PY'` and `'DIFF'` get their own language colors right inside the Bash box.*

---

## Auto-formatted, never altered

Agents cram chains, subshells, and loops onto one dense line — formatted on screen without touching what runs.

- **Bundled `shfmt`:** indents pipelines, subshells, and chains for display; invalid or half-typed Bash stays readable as written.
- **Real `tree-sitter-bash`:** commands, subcommands, flags, launchers (`sudo`, `env`), strings, variables, and operators take your Pi theme’s colors in transparent boxes.
- **Folds long blocks:** collapsed commands keep first 5 + last 5 rows; `ctrl+o` expands both boxes together.

![Raw condensed Bash expanded into a numbered shfmt box, alongside a failed test exit box and a truncated log output with ctrl+o expand hint](screenshots/formatting-and-states.png)

*Display-only `shfmt` formatting above; honest failure status, truncation summary, and tail preview below.*

---

## Clear results, even in narrow panes

Raw output buries exit codes in walls of text, wastes lines on quiet runs, and clips in tight splits.

- **Honest status:** live timer while running, `✓` on success, and `✗ exit` / `✗ timeout` / `✗ aborted` from Pi’s real error flag — never fooled by printed text.
- **Quiet & truncated runs:** empty output folds to one line (`✓ · 0.1s · no output`); truncated runs show `returned / total` size, a 10-line visual tail, and the full-output path.
- **Colored JSON:** complete valid JSON up to 200 KiB highlights in theme colors without reformatting.
- **Fits narrow panes:** headers shed metadata step by step and long commands wrap without losing their end — even with wide Unicode or emoji.

![52-column narrow tmux split showing wide Unicode and emoji wrapping cleanly inside intact borders, a one-line empty output, and a wrapped piped curl with colored JSON](screenshots/narrow-pane.png)

*52-column split: wide Unicode wraps cleanly, empty runs fold to one line, and JSON stays colored.*

---

## Built for long, messy sessions

Tool renderers run on every frame — sloppy ones lag long transcripts, stall on huge input, or let escape codes corrupt your terminal.

- **No lag in long sessions:** finished calls format and highlight once — zero re-parses per redraw.
- **Stays responsive on huge input:** work caps and size cutoffs degrade massive or deeply nested commands cleanly to complete plain text.
- **Strips hostile output:** removes untrusted ANSI escapes, cursor moves, title changes, and clipboard sequences before coloring.
- **Clean reloads, never hijacks Bash:** reuses WASM across `/reload`, clears timers on exit, and registers as a renderer only (`registerToolRenderer()`).

---

## Under the hood

- **Cutoffs:** commands > 16 KiB render complete in plain text; heredoc bodies > 4 KiB per call stay Bash strings; JSON highlights up to 200 KiB.
- **Compatibility:** Pi **1.5.x** & **1.6.x** (CI-tested). Load `pi-pretty-bash` first if another extension also draws Bash. Also installs via `pi install git:github.com/giladbarnea/pi-pretty-bash` (keep one copy enabled).
- **Works well with:** [`pi-pretty-codemode`](https://github.com/giladbarnea/pi-pretty-codemode) · [`@giladbarnea/pi-custom-footer`](https://github.com/giladbarnea/custom-footer) · [`@giladbarnea/pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm) · [`@giladbarnea/pi-simple-team`](https://github.com/giladbarnea/pi-simple-team).

---

## Development

```sh
npm ci
npm test
```

106 offline tests · [MIT](https://github.com/giladbarnea/pi-pretty-bash/blob/main/LICENSE) · [THIRD_PARTY_NOTICES.md](https://github.com/giladbarnea/pi-pretty-bash/blob/main/THIRD_PARTY_NOTICES.md).
