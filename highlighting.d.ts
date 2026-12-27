export type BashTheme = {
  fg(color: "syntaxFunction" | "syntaxKeyword" | "syntaxType" | "syntaxString" | "syntaxVariable" | "syntaxOperator" | "syntaxComment" | "syntaxNumber" | "syntaxPunctuation", text: string): string;
  bold(text: string): string;
  italic(text: string): string;
};

export type BashHighlighter = {
  /** `formatJavascript` reshapes the display of JavaScript heredoc bodies that end at their own terminator. */
  highlight(source: string, theme: BashTheme, formatJavascript?: (source: string) => string): string;
  dispose(): void;
};

export type HighlightCode = (source: string, language: string, fromFile?: boolean) => string[];
export type LanguageFromPath = (path: string) => string | undefined;

export const MAX_SOURCE_LENGTH: number;

export function createBashHighlighter(highlightCode: HighlightCode, languageFromPath?: LanguageFromPath): Promise<BashHighlighter>;
