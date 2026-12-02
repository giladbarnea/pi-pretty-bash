![Flat dark transparent box containing balanced, indented syntax-colored Bash and diff token bars](screenshots/banner.png)

<div align="center">

# pi-pretty-bash

> **Bash tool calls should look like Bash.**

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

*Short commands stay one colored line. Multiline commands open numbered boxes, and complete JSON results highlight automatically.*

---

## Install

```sh
pi install npm:@giladbarnea/pi-pretty-bash
```

Pi 1.5.x & 1.6.x · bundled WASM (`shfmt` + `tree-sitter-bash`) · no system binaries · zero config.

---

## Polyglot heredocs

Quote a heredoc delimiter to declare its language — just like a Markdown fence.

- **Supported labels:** `'PY'`, `'PYTHON'`, `'JS'`, `'TS'`, `'JSON'`, `'DIFF'`, `'PATCH'`, `'RUBY'` (and aliases) highlight through Pi’s own grammars.
- **Live while streaming:** heredoc bodies get their language colors before the closing delimiter even arrives.
- **Predictable fallback:** unquoted delimiters or generic labels like `'EOF'` stay string-colored.

![Python and diff heredocs syntax-highlighted inside numbered Bash tool boxes](screenshots/heredoc-polyglot.png)

*`'PY'` and `'DIFF'` get their own language colors right inside the Bash box.*

---

## Auto-formatted, never altered

Dense one-liners are hard to audit mid-run. `pi-pretty-bash` cleans up the view without changing a single byte sent to Bash or the model.

- **Bundled `shfmt`:** indents pipelines, subshells, and chains for display; unparseable input stays as written.
- **Real `tree-sitter-bash`:** commands, subcommands, flags, strings, variables, operators, and redirections each take your Pi theme’s colors.
- **Smart collapse & results:** long commands fold the middle (first 5 + last 5 rows); outputs show live duration, real Pi error status (`✗ exit 1`, `✗ timeout`), 10-line visual tails, and truncation counts (`ctrl+o` to expand).

![Raw condensed Bash expanded into a numbered shfmt box, alongside a failed test exit box and a truncated log output with ctrl+o expand hint](screenshots/formatting-and-states.png)

*Display-only `shfmt` formatting above; real error status, truncation summary, and tail preview below.*

---

## Transparent & composable

- **No box backgrounds:** borders stay crisp and your terminal background shows straight through.
- **Renderer-only:** uses `registerToolRenderer()` — never replaces Bash parameters, execution, or model output.
- **Sanitized display:** strips untrusted ANSI/VT control sequences before styling so noisy command output cannot break the TUI.
- **Zero redraw tax:** formats and highlights each command once per input and theme; scrolling or redrawing never re-parses past calls.

---

## Under the hood

### Guardrails

- **Bash highlighting:** commands up to 16 KiB (within parse work budget); larger input renders complete in plain text.
- **Heredoc highlighting:** up to 4 KiB cumulative embedded text per command; beyond that keeps Bash string colors.
- **JSON output:** complete valid JSON up to 200 KiB highlights without reformatting; partial or larger output stays plain.

### Compatibility

- Supports **Pi 1.5.x** and **1.6.x**.
- Composes with extensions that own or extend Bash; if another extension also draws Bash, load `pi-pretty-bash` first so its renderer wins.
- Also installs from Git (`pi install git:github.com/giladbarnea/pi-pretty-bash`); keep only one copy enabled.

### Works well with

- [`@giladbarnea/pi-custom-footer`](https://github.com/giladbarnea/custom-footer) — responsive context, prompt cache, cost, and loaded skills around the editor.
- [`@giladbarnea/pi-keep-cache-warm`](https://github.com/giladbarnea/pi-keep-cache-warm) — keeps prompt caches warm past Pi’s idle limit while waiting on scheduled wake-ups.
- [`@giladbarnea/pi-simple-team`](https://github.com/giladbarnea/pi-simple-team) — flat, live multi-agent teams in Pi.

---

## Development

```sh
npm ci
npm test
```

106 offline tests cover `shfmt` formatting, `tree-sitter-bash` and streaming heredoc highlighting, JSON output, collapse toggles, sanitization, and Pi renderer composition.
