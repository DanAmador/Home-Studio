import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, retryReach } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { DiagnosticsButton } from "@/views/DiagnosticsButton";

/** What each tool is given, for the engine's address (docs read 2026-11-08: Claude Code, Codex and Cursor take the address; Claude Desktop's file takes commands, so mcp-remote carries it). */
const tools = (url: string): { name: string; where: string; text: string }[] => [
  { name: "Claude Code", where: "Terminal", text: `claude mcp add --transport http homestudio ${url}` },
  { name: "Codex", where: "Terminal", text: `codex mcp add homestudio --url ${url}` },
  { name: "Cursor", where: "~/.cursor/mcp.json", text: JSON.stringify({ mcpServers: { homestudio: { url } } }, null, 2) },
  {
    name: "Claude Desktop",
    where: "~/Library/Application Support/Claude/claude_desktop_config.json",
    text: JSON.stringify({ mcpServers: { homestudio: { command: "npx", args: ["-y", "mcp-remote", url] } } }, null, 2),
  },
];

/** `#/:connect`: one copyable setup per AI tool, and whether one has asked the engine lately (ships 469). */
export function ConnectView() {
  const q = useQuery({ queryKey: ["assistants"], queryFn: api.assistants, refetchInterval: 3000, retry: retryReach });
  const latest = q.data?.seen[0];
  return (
    <div className="mx-auto max-w-[820px] space-y-6 px-5 pb-24 pt-6">
      <header className="flex flex-wrap items-end gap-4">
        <h1 className="font-display text-4xl leading-none">Connect an assistant</h1>
        <p role="status" className="tc ml-auto flex items-center gap-2 text-xs text-muted-foreground">
          <span className={cn("size-2 rounded-full", latest ? "bg-ok" : "bg-muted-foreground/40")} />
          {latest ? `${latest.name} connected ${relativeTime(latest.at)}` : "Not connected yet"}
        </p>
        <DiagnosticsButton />
      </header>
      {q.data && (
        <ul className="space-y-4">
          {tools(q.data.url).map((t) => (
            <li key={t.name} className="space-y-2 rounded-xl border bg-card/50 p-4">
              <div className="flex items-baseline gap-3">
                <h2 className="font-medium">{t.name}</h2>
                <span className="tc truncate text-[12px] text-muted-foreground">{t.where}</span>
                <Copier text={t.text} label={t.name} />
              </div>
              <pre className="tc overflow-x-auto rounded-md bg-muted/50 p-3 text-xs">{t.text}</pre>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm text-muted-foreground">ChatGPT needs a public link; that comes later.</p>
    </div>
  );
}

function Copier({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      size="sm"
      variant="outline"
      className="ml-auto"
      aria-label={`Copy ${label} setup`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          /* no clipboard in this context */
        }
      }}
    >
      {done ? <Check /> : <Copy />}
      {done ? "Copied" : "Copy"}
    </Button>
  );
}
