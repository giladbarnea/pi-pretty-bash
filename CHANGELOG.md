# Changelog

<!-- Pi shows new entries after an update: what's new for the user (improvements, fixes, breaking changes), in one to three short lines. Add yours at the top, under "## Unreleased"; the release writes the version number. -->

## Unreleased

- Heredocs marked `'EOF'` now get the colors of the program that runs them: Python or Node, also through `uv run`.
- Long scripts get their colors too, both these and ones labelled `'PY'`, `'JS'` and so on: up to 16 KiB per command instead of 4 KiB.
- With [Pretty Codemode](https://github.com/giladbarnea/pi-pretty-codemode), the JavaScript ones among them are also formatted on screen. The command that runs doesn't change.
- Very long sessions freeze less: most of all on `/reload`, and also on `Ctrl+O` and when opening.

## 1.0.22

- In long sessions, opening, `/reload` and `Ctrl+O` are faster.
