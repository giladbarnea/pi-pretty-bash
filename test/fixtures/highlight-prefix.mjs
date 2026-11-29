// Highlights one Bash source given as argv[2] and prints whether it came back colored.
import { highlightCode, initTheme } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "../../highlighting.js";

initTheme("dark", false);
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
const highlighter = await createBashHighlighter(highlightCode);
const source = process.argv[2];
console.log(highlighter.highlight(source, theme) === source ? "plain" : "colored");
highlighter.dispose();
