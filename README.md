<div align="center">

# Pretty Bash

> **Bash should be beautiful.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-pretty-bash.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-bash)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/pi-pretty-bash.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/pi-pretty-bash/actions/workflows/test.yml)
[![Pi 1.10 and 1.11](https://shieldcn.dev/badge/Pi-1.10_%7C_1.11.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![tree-sitter bash](https://shieldcn.dev/badge/tree_sitter-bash.svg?variant=secondary)](https://github.com/tree-sitter/tree-sitter-bash)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/pi-pretty-bash.svg?variant=secondary)](https://github.com/giladbarnea/pi-pretty-bash/blob/main/LICENSE)

A drop-in Bash renderer for Pi with rich syntax highlighting, formatting, and crisp result boxes.

</div>

---

## Install

```sh
pi install npm:@giladbarnea/pi-pretty-bash
```

Pi 1.10 & 1.11 · bundled WASM, no system binaries · zero config.

---

## Cramped one-liners become readable Bash

Agents cram chains, subshells and loops onto one dense line. Pretty Bash lays them out on screen without touching what runs.

- **Formatted for display only:** bundled `shfmt` indents the command you see. Bash and the model get the exact original bytes; half-typed or invalid Bash stays as written.
- **Real Bash grammar:** `tree-sitter-bash` gives commands (also after launchers such as `sudo` or `env`), subcommands (`git fetch`), flags, strings, variables and redirections their own theme colors.
- **Long blocks fold:** a collapsed command over ten rows keeps its first and last five; `Ctrl+O` expands the command and its result together.

---

## Heredocs in their own language

Quote a heredoc delimiter to declare its language, like a Markdown fence.

- **Labels:** `'PY'`, `'JS'`, `'TS'`, `'JSON'`, `'DIFF'`, `'RUBY'` and a few aliases get that language's colors from Pi's own highlighter.
- **Or just run it:** under any other all-capital quoted delimiter, such as `'EOF'`, a body that `python`, `node` or `uv run python` runs as its script gets that language's colors too.
- **Or write a file:** `cat > app.py <<'EOF'` gets Python colors from the filename.
- **Live while streaming:** the body takes its colors before the closing delimiter arrives.
- **JavaScript laid out too:** with [Pretty Codemode](https://github.com/giladbarnea/pi-pretty-codemode) loaded, a closed JavaScript body is formatted once the call has fully arrived.

---

## Mobile friendly, zero redraw tax

- **Fits a phone or a tmux split:** the header sheds details step by step, and long commands wrap without losing their end, even with wide Unicode and emoji.
- **Transparent boxes:** no background paint, so your terminal shows through, and a theme switch recolors past calls.
- **Zero redraw tax:** each command is formatted and highlighted once. Scrolling a long session never parses past calls again.

---

## Results at a glance

- **Honest status:** a live timer, then `✓`, or `✗ exit 1`, `✗ timeout` or `✗ aborted`, taken from Pi's error flag, never from text that merely looks like one.
- **Colored JSON:** complete JSON up to 200 KiB, and JSON Lines such as `jq -c` output, get Pi's JSON colors, as written.
- **No wasted rows:** empty output is one line (`✓ · 0.2s · no output`); long output shows its last ten rows; truncated output shows returned and total size, and the full-output path.

---

## Under the hood

- **Renderer only:** registers with `registerToolRenderer()`. Bash's parameters, execution and the result sent to the model are untouched.
- **Terminal-safe:** escape codes and control characters from commands and output are stripped before Pretty Bash applies its own colors.
- **Cutoffs:** commands over 16 KiB render complete in plain text.
- **Compatibility:** other extensions can own the Bash tool and add parameters. If another extension also draws Bash, load Pretty Bash first.

### Works well with

- [`@giladbarnea/pi-pretty-codemode`](https://github.com/giladbarnea/pi-pretty-codemode): draws Bash calls nested in Code Mode with this highlighter, and lends its JavaScript formatter to `'JS'` heredocs here.
- [`@giladbarnea/side`](https://github.com/giladbarnea/pi-side-chat): a live side chat's Bash rows draw with this renderer.

---

## Development

```sh
npm ci
npm test
```

To try a checkout: `pi install .`, then `/reload`. Keep only one copy enabled.

Bundled grammar licenses: [THIRD_PARTY_NOTICES.md](https://github.com/giladbarnea/pi-pretty-bash/blob/main/THIRD_PARTY_NOTICES.md).
