import { useEffect, useState } from "react";

const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");

/**
 * Keeps a file dropped anywhere on the page from opening in the tab (which leaves HomeStudio), and
 * says what was refused. Drags inside the page (the timeline's) carry no files and pass untouched.
 */
export function useFileDrop(): string | null {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      // Taken, so the drop comes here and not to the browser.
      e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      // A place that takes the file (the library, the Scenes row) has taken this drop already.
      if (e.defaultPrevented) return;
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files ?? []);
      const what = files.length === 1 ? files[0]!.name : files.length > 1 ? `${files.length} files` : "the file";
      setSaid(`HomeStudio can't take a dropped file yet, so ${what} wasn't brought in.`);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(null), 5000);
    return () => clearTimeout(t);
  }, [said]);
  return said;
}
