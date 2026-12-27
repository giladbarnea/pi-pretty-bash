# Changelog

<!-- Pi shows new entries after an update: what's new for the user (improvements, fixes, breaking changes), in one to three short lines. Add yours at the top, under "## Unreleased"; the release writes the version number. -->

## Unreleased

- See syntax colors while writing files with `cat > app.py <<'EOF'`: the filename picks the language.
- With the private Visible Rows extension, long sessions open faster: Bash rows prepare their display only when drawn.

## 1.0.23

- Heredocs marked `'EOF'` now get the colors of the program that runs them: Python or Node, also through `uv run`.
- Long scripts get their colors too, both these and ones labelled `'PY'`, `'JS'` and so on: up to 16 KiB per command instead of 4 KiB.
- With [Pretty Codemode](https://github.com/giladbarnea/pi-pretty-codemode), the JavaScript ones among them are also formatted on screen. The command that runs doesn't change.
- Very long sessions freeze less on `/reload`, and a little less when opening and on `Ctrl+O`.

## 1.0.22

- In long sessions, opening, `/reload` and `Ctrl+O` are faster.
