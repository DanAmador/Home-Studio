import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { YOUTUBE_CONNECT_URL, api, retryReach } from "@/lib/api";
import type { Connections } from "@homestudio/contract/api";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { destinationsOffered, auditWord, connectedCount, connectionsShown, destinationWord, disconnectedWord } from "@/lib/deliveries";
import { cn } from "@/lib/utils";

const CONNECTIONS = ["connections"] as const;

/**
 * What the engine says of each destination's connection. One query for the whole studio: the Settings page and the
 * Delivery panel's Send both read it, so a Connect or a changed audit answer in one is the answer in the other.
 */
export function useConnections() {
  return useQuery({ queryKey: CONNECTIONS, queryFn: api.connections, retry: retryReach });
}

/**
 * Where finished videos can be delivered, one row each, on the Settings page's Accounts. An account is connected once,
 * for everything — it belongs to no one composition and to no one render — so it sits with the engine's own set-up
 * rather than on a page about renders (HomeStudio#118). Which destinations a video goes to is its own, and is picked in
 * its project sheet.
 *
 * YouTube is the one that can be connected so far: its row holds Connect, and only the owner sees it (756: a comedian posts by hand). TikTok, and a destination a plug-in adds, have a row that says so.
 */
export function DestinationRows() {
  // The engine answers an unreadable token file with an error, which is shown as one: reading it as "not connected"
  // would invite Connect over a token that is only unreadable for now.
  const connections = useConnections();
  const destinations = destinationsOffered(useConfiguration().destinations, useOwnerTools().simple);
  const shown = connectionsShown(connections);
  const connected = shown ? connectedCount(shown) : 0;
  const line = shown ? `${connected} of ${destinations.length} connected` : connections.isError ? "Can't read the connections" : "Checking…";
  return (
    <div className="space-y-2">
      <p className="tc flex items-center gap-2 text-xs text-muted-foreground">
        <span className={cn("size-1.5 rounded-full", connections.isError ? "bg-destructive" : connected > 0 ? "bg-ok" : "bg-muted-foreground/40")} />
        {line}
      </p>
      {connections.isError && <p role="alert" className="text-xs text-destructive">{connections.error instanceof Error ? connections.error.message : String(connections.error)}</p>}
      {destinations.map((d) =>
        d.id === "youtube" ? (
          shown?.youtube ? (
            <YouTubeRow key={d.id} state={shown.youtube} purpose={d.purpose} />
          ) : shown ? (
            <PlainRow key={d.id} name={d.name} purpose={d.purpose} word="Not enabled in this configuration" />
          ) : (
            <PlainRow key={d.id} name={d.name} purpose={d.purpose} word={connections.isError ? "Can't read its connection" : "Checking…"} />
          )
        ) : (
          <PlainRow key={d.id} name={d.name} purpose={d.purpose} word="Can't be connected from the studio yet" />
        ),
      )}
    </div>
  );
}

/** A destination with nothing to press yet: its name, what it is for and why there is no button. */
function PlainRow({ name, purpose, word }: { name: string; purpose: string; word: string }) {
  return (
    <div className="rounded-md border px-3 py-2 text-xs">
      <p>
        <span className="font-medium text-foreground">{name}</span> <span className="text-muted-foreground">· {purpose}</span>
      </p>
      <p className="text-muted-foreground">{word}</p>
    </div>
  );
}

/**
 * YouTube's row: who is connected, Connect or Disconnect, and the one thing the owner has to tell the engine. Connect
 * is a link that opens Google in a new tab, because the studio is the owner's open work and Google's page replaces
 * whatever it is shown in; the answer comes back by the engine's own page, and the status is read again when this tab
 * is looked at once more.
 */
function YouTubeRow({ state: { state, account, audited }, purpose }: { state: NonNullable<Connections["youtube"]>; purpose: string }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // The engine answers with the connection as it now stands, which replaces the cached one: the line above counts from it.
  const act = async (call: () => Promise<Connections>) => {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      const answer = await call();
      queryClient.setQueryData(CONNECTIONS, { youtube: answer.youtube });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    setNote(null);
    setError(null);
    try {
      const answer = await api.disconnectYouTube();
      queryClient.setQueryData(CONNECTIONS, { youtube: answer.youtube });
      setNote(disconnectedWord(answer.revoked));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5 rounded-md border px-3 py-2 text-xs">
      <p>
        <span className="font-medium text-foreground">YouTube</span> <span className="text-muted-foreground">· {purpose}</span>
        <span className="block text-muted-foreground">{destinationWord(state, account)}</span>
      </p>
      {state === "connected" ? (
        <>
          <label className="flex cursor-pointer items-start gap-2">
            <input type="checkbox" checked={audited === true} disabled={busy} onChange={(ev) => void act(() => api.setYouTubeAudited(ev.target.checked))} className="mt-0.5 accent-primary" />
            <span>
              Google has audited this project
              <span className="block text-muted-foreground">{auditWord(audited === true)}</span>
            </span>
          </label>
          <Button type="button" size="sm" variant="ghost" className="h-7 text-muted-foreground hover:text-destructive" disabled={busy} onClick={() => void disconnect()}>
            Disconnect
          </Button>
        </>
      ) : state === "disconnected" ? (
        <Button asChild size="sm" className="h-7">
          <a href={YOUTUBE_CONNECT_URL} target="_blank" rel="noreferrer">
            Connect
          </a>
        </Button>
      ) : (
        <Button type="button" size="sm" className="h-7" disabled>
          Connect
        </Button>
      )}
      {note && <p role="status" className="text-muted-foreground">{note}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  );
}
