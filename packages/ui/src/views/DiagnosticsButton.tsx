import { useState } from "react";
import { Check, ClipboardCopy } from "lucide-react";
import { Button } from "@/components/ui/button";

/** What Copy diagnostics puts on the clipboard: the engine's version, system and last log lines, written without keys. When the engine can't answer, the page says so and what it can. */
export async function diagnosticsOf(): Promise<string> {
  try {
    const res = await fetch("/api/diagnostics");
    if (res.ok) return ((await res.json()) as { text: string }).text;
    return `The engine answered ${res.status} to the diagnostics request.\n${navigator.userAgent}`;
  } catch {
    return `The engine did not answer.\n${navigator.userAgent}\nIts log is in the store's logs folder (engine.log, last-crash.txt).`;
  }
}

/** The button for Settings and for error screens: nothing is sent anywhere, it is only copied. */
export function DiagnosticsButton({ className }: { className?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(await diagnosticsOf());
      setState("copied");
    } catch {
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2500);
  };
  return (
    <Button type="button" variant="outline" size="sm" className={className} onClick={() => void copy()}>
      {state === "copied" ? <Check className="size-4" /> : <ClipboardCopy className="size-4" />}
      {state === "copied" ? "Copied" : state === "failed" ? "Couldn't copy" : "Copy diagnostics"}
    </Button>
  );
}
