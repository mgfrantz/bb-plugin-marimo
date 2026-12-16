/**
 * A Marimo notebook is a Python file that imports marimo and defines an App.
 * The patterns are ASCII, so chunked scanning only needs a small carry-over
 * window for matches that straddle a read boundary.
 */
const IMPORT_PATTERN =
  /(?:^|\n)[ \t]*(?:import\s+marimo\b|from\s+marimo\s+import\b)/;
const APP_PATTERN = /\bmarimo\.App\s*\(/;
const CARRY_CHARS = 128;

export function isMarimoNotebookSource(text: string): boolean {
  return IMPORT_PATTERN.test(text) && APP_PATTERN.test(text);
}

export interface MarimoNotebookDetector {
  /** Feed the next decoded chunk; true once both markers have been seen. */
  push(chunk: string): boolean;
  /** Verdict after the whole file has been pushed. */
  matched(): boolean;
}

export function createMarimoNotebookDetector(): MarimoNotebookDetector {
  let importSeen = false;
  let appSeen = false;
  let carry = "";
  return {
    push(chunk: string): boolean {
      if (importSeen && appSeen) return true;
      const windowText = carry + chunk;
      if (!importSeen && IMPORT_PATTERN.test(windowText)) importSeen = true;
      if (!appSeen && APP_PATTERN.test(windowText)) appSeen = true;
      carry = windowText.slice(-CARRY_CHARS);
      return importSeen && appSeen;
    },
    matched(): boolean {
      return importSeen && appSeen;
    },
  };
}
