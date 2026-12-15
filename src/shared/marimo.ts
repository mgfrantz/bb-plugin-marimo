/**
 * A Marimo notebook is a Python file that imports marimo and defines an App.
 * Check only the file head; callers bound how much they read.
 */
export function isMarimoNotebookSource(text: string): boolean {
  return (
    /(?:^|\n)[ \t]*(?:import\s+marimo\b|from\s+marimo\s+import\b)/.test(text) &&
    /\bmarimo\.App\s*\(/.test(text)
  );
}
