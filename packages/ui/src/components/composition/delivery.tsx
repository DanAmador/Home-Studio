import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Send, Ship, Sparkles, X } from "lucide-react";
import type { CompositionDelivery, CompositionDeliveryEdit, ConnectionStatus, DeliveryMetadata, SendToYouTube, SentToYouTube } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, explain, retryReach } from "@/lib/api";
import { useConnections } from "@/components/Destinations";
import { useConfiguration } from "@/lib/configuration";
import { useOwnerTools } from "@/lib/owner-tools";
import { DELIVERY_WORD, destinationsOffered, EMPTY_DELIVERY, alreadySentTo, categoryOptions, connectionsShown, deliveryState, destinationWord, formatLabel, formatRows, privacyWord, safeLink, sendFailedWord, sendFormats, sendSays, sentTo, whenWord, writeWarning, tagsOf, writeFailedWord, writtenFormats, type DestinationId } from "@/lib/deliveries";

/**
 * What a composition goes out as (HomeStudio#118), wherever it is shown. The metadata belongs to the video, so
 * the form is the composition's — it lives in the Project sheet beside what the video is for. What belongs to a
 * take is only whether it is the one that ships, so that control goes where a take is open: the exports panel.
 */

export const deliveryKey = (composition: string) => ["delivery", composition];

export function useDelivery(composition: string) {
  return useQuery({ queryKey: deliveryKey(composition), queryFn: () => api.delivery(composition), retry: retryReach });
}

/** Writes part of a composition's delivery; the list is asked again, since a pick changes which render it marks. */
export function useSetDelivery(composition: string, onError?: (message: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (edit: CompositionDeliveryEdit) => api.setDelivery(composition, edit),
    onSuccess: (next) => {
      queryClient.setQueryData(deliveryKey(composition), next);
      void queryClient.invalidateQueries({ queryKey: ["exports"] });
    },
    onError: (err) => onError?.(explain(err).detail),
  });
}

/**
 * Claude writes the shared words and each shipping format's. The result is the delivery, so it goes where a save's
 * does; a failure is not a save's, because the engine's reason is the useful part and `explain` would say "try
 * again in a moment" of a config that names no agent.
 */
function useWriteDelivery(composition: string, onError: (message: string) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.writeDelivery(composition),
    onSuccess: (next) => {
      queryClient.setQueryData(deliveryKey(composition), next);
      void queryClient.invalidateQueries({ queryKey: ["exports"] });
    },
    onError: (err) => onError(err instanceof ApiError && (err.code === "no_agent" || err.code === "agent_failed") ? writeFailedWord(err.message) : explain(err).detail),
  });
}

/**
 * Sends to YouTube. The delivery is read again whether the send worked or not: a send that fails part way has put
 * the earlier formats up and recorded them, and the list of what was sent is the only way back to them.
 */
function useSendToYouTube(composition: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SendToYouTube) => api.sendToYouTube(composition, body),
    onSettled: () => queryClient.invalidateQueries({ queryKey: deliveryKey(composition) }),
  });
}

/** Text written to the engine when it is left or Enter is pressed, and only when it changed. */
function Committed({ value, onCommit, placeholder, label, area }: { value: string; onCommit: (v: string) => void; placeholder?: string; label: string; area?: boolean }) {
  const [draft, setDraft] = useState(value);
  const [was, setWas] = useState(value);
  if (value !== was) {
    setWas(value);
    setDraft(value);
  }
  const commit = () => {
    if (draft.trim() !== value.trim()) onCommit(draft);
  };
  const common = { value: draft, placeholder, "aria-label": label, onBlur: commit, onChange: (e: { target: { value: string } }) => setDraft(e.target.value) };
  return area ? (
    <Textarea {...common} className="min-h-14 text-xs md:text-xs" onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.currentTarget.blur()} />
  ) : (
    <Input {...common} className="h-8 text-xs md:text-xs" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
  );
}

/**
 * The composition's delivery: the CRM record it is linked to, what it is published as, and where it goes.
 * Written once for the video; every render of it is delivered with it. Send, on a destination's row, is the one
 * control here that does something outside the studio.
 */
export function DeliveryForm({ composition, fallbackTitle, fallbackAbout, formats }: { composition: string; fallbackTitle: string; fallbackAbout: string; formats: string[] }) {
  const delivery = useDelivery(composition);
  const destinations = destinationsOffered(useConfiguration().destinations, useOwnerTools().simple);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [wrote, setWrote] = useState(false);
  const save = useSetDelivery(composition, setError);
  const write = useWriteDelivery(composition, setError);
  const send = useSendToYouTube(composition);
  const connections = useConnections();
  const change = (edit: CompositionDeliveryEdit) => (setError(null), setWrote(false), save.mutate(edit));
  const writing = write.isPending;
  // Held for a send as for a write, and for the same reason: the words are fixed as they go up, and one changed meanwhile would be recorded against a video that does not carry it.
  const sending = send.isPending;
  const writeIt = () => {
    setAsking(false);
    setError(null);
    write.mutate(undefined, { onSuccess: () => setWrote(true) });
  };

  if (delivery.isPending) return <p className="px-3.5 py-3 text-xs text-muted-foreground">Reading the delivery…</p>;
  const d = delivery.data ?? EMPTY_DELIVERY;
  const setField = (i: number, patch: Partial<{ key: string; value: string }>) => change({ fields: d.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const written = writtenFormats(d.ships, formats);
  const { simple } = useOwnerTools();
  const rows = formatRows(d, written);
  const warning = writeWarning(d, written, save.isPending);
  const connection = connectionsShown(connections);
  const toggle = (id: DestinationId) => change({ destinations: d.destinations.includes(id) ? d.destinations.filter((x) => x !== id) : [...d.destinations, id] });

  return (
    // A flex column and not `space-y`: the fieldsets below are `contents`, and spacing set on a parent reaches only its direct children.
    <div className="flex flex-col gap-3 border-b px-3.5 py-3">
      {/* Held while Claude writes: an edit made meanwhile would be written over by the answer, with no undo to get it back. */}
      <fieldset disabled={writing || sending} className="contents">
        {!simple && (
          <label className="block space-y-1">
            <span className="legend">CRM record</span>
            <Committed label="CRM record" value={d.record} placeholder="URL or id" onCommit={(record) => change({ record })} />
          </label>
        )}

        <label className="block space-y-1">
          <span className="legend">Published title</span>
          <Committed label="Published title" value={d.title} placeholder={fallbackTitle} onCommit={(title) => change({ title })} />
        </label>

        <label className="block space-y-1">
          <span className="legend">Description</span>
          <Committed area label="Description" value={d.description} placeholder={fallbackAbout} onCommit={(description) => change({ description })} />
        </label>

        <label className="block space-y-1">
          <span className="legend">Tags</span>
          <Committed label="Tags" value={d.tags.join(", ")} placeholder="tag, tag, tag" onCommit={(text) => change({ tags: tagsOf(text) })} />
        </label>
      </fieldset>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled={writing || sending} onClick={() => (warning ? setAsking(true) : writeIt())}>
            <Sparkles className="size-3.5" /> {writing ? "Writing…" : "Write it for me"}
          </Button>
        </div>
        {asking && warning && (
          <div role="alertdialog" aria-label="Replace what is written here" className="space-y-2 rounded-lg border border-destructive/50 px-2.5 py-2">
            <p className="text-xs leading-snug">{warning}</p>
            <div className="flex gap-2">
              <Button type="button" variant="destructive" size="sm" className="h-7 text-xs" onClick={writeIt}>
                Replace them
              </Button>
              <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" autoFocus onClick={() => setAsking(false)}>
                Keep mine
              </Button>
            </div>
          </div>
        )}
        {wrote && !writing && <p role="status" className="text-[12px] leading-snug text-muted-foreground">Written.</p>}
      </div>

      <fieldset disabled={writing || sending} className="contents">
        <div className="space-y-1">
          <span className="legend block">Per format</span>
          {rows.length > 0 && (
            <ul className="divide-y rounded-lg border">
              {rows.map(({ format, overridden }) => (
                <li key={format}>
                  <FormatWords
                    format={format}
                    overridden={overridden}
                    words={d.formats[format]}
                    shared={{ title: d.title || fallbackTitle, description: d.description || fallbackAbout, tags: d.tags }}
                    onChange={(words) => change({ formats: { [format]: words } })}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        <label className="flex cursor-pointer items-start gap-2 text-xs">
          <input type="checkbox" checked={d.madeForKids} onChange={(e) => change({ madeForKids: e.target.checked })} className="mt-0.5 accent-primary" />
          <span>Made for kids</span>
        </label>

        <label className="block space-y-1">
          <span className="legend">Category</span>
          <select
            value={d.categoryId}
            onChange={(e) => change({ categoryId: e.target.value })}
            className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            {categoryOptions(d.categoryId).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <div className="space-y-1">
          <span className="legend block">Fields</span>
          {d.fields.map((f, i) => (
            <div key={i} className="flex items-center gap-1">
              <Input defaultValue={f.key} onBlur={(ev) => ev.target.value !== f.key && setField(i, { key: ev.target.value })} placeholder="Key" aria-label="Field key" className="h-8 w-2/5 text-xs md:text-xs" />
              <Input defaultValue={f.value} onBlur={(ev) => ev.target.value !== f.value && setField(i, { value: ev.target.value })} placeholder="Value" aria-label="Field value" className="h-8 flex-1 text-xs md:text-xs" />
              <Button type="button" variant="ghost" size="sm" className="h-8 w-8 p-0 text-muted-foreground" aria-label="Remove field" onClick={() => change({ fields: d.fields.filter((_, j) => j !== i) })}>
                <X className="size-3.5" />
              </Button>
            </div>
          ))}
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => change({ fields: [...d.fields, { key: "key", value: "" }] })}>
            <Plus className="size-3.5" /> Add a field
          </Button>
        </div>

        <div className="space-y-1">
          <span className="legend block">Destinations</span>
          <ul className="divide-y rounded-lg border">
            {destinations.map((dest) => (
              <li key={dest.id} className="px-2.5 py-1.5 text-xs">
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={d.destinations.includes(dest.id)} onChange={() => toggle(dest.id)} className="accent-primary" />
                    <span>{dest.name}</span>
                    <span className={dest.id === "youtube" ? "text-[12px] text-muted-foreground" : "truncate text-[12px] text-muted-foreground"}>
                      · {dest.id !== "youtube" ? "not connected" : connection ? (connection.youtube ? destinationWord(connection.youtube.state, connection.youtube.account) : "not enabled in this configuration") : connections.isError ? "can't read the connection" : "checking…"}
                    </span>
                  </label>
                  <span className="shrink-0 text-[12px] text-muted-foreground">{dest.id === "youtube" ? sentWord(sentTo(d, "youtube").length) : DELIVERY_WORD[deliveryState(composition, dest.id)]}</span>
                </div>
                {dest.id === "youtube" && <YouTubeSend delivery={d} fallbackTitle={fallbackTitle} connection={connection?.youtube} held={save.isPending} send={send} />}
              </li>
            ))}
          </ul>
        </div>
      </fieldset>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** The right-hand word of YouTube's row: how many videos of this composition it holds. */
const sentWord = (count: number): string => (count === 0 ? "Not sent" : `${count} sent`);

/**
 * An address from the delivery file as a link, when it is safe to follow (`safeLink`), and as plain text when it is
 * not: the file is the owner's to edit by hand, and what it holds is not trusted to be an address.
 */
function VideoLink({ url }: { url: string }) {
  const href = safeLink(url);
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className="break-all underline underline-offset-2">
      {url}
    </a>
  ) : (
    <span className="break-all">{url}</span>
  );
}

/**
 * Send, on YouTube's row, which only the owner sees. It posts to the owner's real channel under their name and cannot be taken back from the
 * studio, so a press only opens the question: it says which formats, which take of each, under which title and
 * whether they will land private (`sendSays`), and nothing is sent until that is answered. The question is held to
 * the words it was asked in. If what would be sent changes while it is open, a pick in the exports panel or an
 * audit answer in the status menu, it is withdrawn and asked afresh, so a yes only ever answers what it shows.
 *
 * The request is one that answers when every upload is done, so while it is out there is only "sending", and the
 * result per format appears when it comes back. No bar: the engine does not report progress to the page.
 */
function YouTubeSend({ delivery, fallbackTitle, connection, held, send }: { delivery: CompositionDelivery; fallbackTitle: string; connection: ConnectionStatus | undefined; held: boolean; send: ReturnType<typeof useSendToYouTube> }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [withdrawn, setWithdrawn] = useState(false);
  const [result, setResult] = useState<SentToYouTube | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formats = sendFormats(delivery);
  const connected = connection?.state === "connected";
  const says = connected ? sendSays(delivery, formats, connection, fallbackTitle) : null;
  if (asking !== null && asking !== says) {
    setAsking(null);
    setWithdrawn(true);
  }
  const sending = send.isPending;
  const sent = sentTo(delivery, "youtube");
  // The engine refuses a take that is already up unless told to send it again, and the question has said so in as many words by now.
  const again = formats.some((f) => delivery.ships[f] !== undefined && alreadySentTo(delivery, f, delivery.ships[f]!) !== undefined);

  const go = () => {
    setAsking(null);
    setWithdrawn(false);
    setResult(null);
    setError(null);
    send.mutate(
      { formats, replace: again },
      {
        onSuccess: setResult,
        onError: (err) => setError(sendFailedWord(err)),
      },
    );
  };

  const why = !connected
    ? connection?.state === "no-credentials"
      ? "Set up the OAuth client first."
      : "Connect YouTube first."
    : formats.length === 0
      ? "Choose a take in a format first."
      : null;

  return (
    <div className="mt-1.5 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" className="h-8 text-xs" disabled={why !== null || sending || held || asking !== null} onClick={() => (setWithdrawn(false), setAsking(says))}>
          <Send className="size-3.5" /> {sending ? "Sending…" : "Send to YouTube"}
        </Button>
        {why && <p className="min-w-0 flex-1 text-[12px] leading-snug text-muted-foreground">{why}</p>}
      </div>
      {sending && (
        <p role="status" className="text-[12px] leading-snug text-muted-foreground">
          Sending {formats.map(formatLabel).join(", ")}…
        </p>
      )}
      {asking !== null && !sending && (
        <div role="alertdialog" aria-label="Send to YouTube" className="space-y-2 rounded-lg border border-destructive/50 px-2.5 py-2">
          <p className="whitespace-pre-line text-xs leading-snug">{asking}</p>
          <div className="flex gap-2">
            <Button type="button" variant="destructive" size="sm" className="h-7 text-xs" disabled={held} onClick={go}>
              {formats.length === 1 ? "Send the video" : `Send ${formats.length} videos`}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" autoFocus onClick={() => setAsking(null)}>
              Don't send
            </Button>
          </div>
        </div>
      )}
      {withdrawn && asking === null && !sending && (
        <p role="status" className="text-[12px] leading-snug text-muted-foreground">
          What would be sent changed, so nothing was sent. Press Send again.
        </p>
      )}
      {error && <p role="alert" className="text-xs leading-snug text-destructive">{error}</p>}
      {result && !sending && (
        <div role="status" className="space-y-1 text-[12px] leading-snug">
          <p className="text-muted-foreground">{result.sent.length === 1 ? "Sent. What YouTube did with it:" : `Sent ${result.sent.length} videos. What YouTube did with each:`}</p>
          <ul className="space-y-1">
            {result.sent.map((v) => (
              <li key={v.videoId}>
                <span className="font-medium">{formatLabel(v.format)}</span> <VideoLink url={v.url} />
                <span className="block text-muted-foreground">{privacyWord(result.privacy[v.format])}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {sent.length > 0 && (
        <div className="space-y-1">
          <span className="legend block">Sent to YouTube, newest first</span>
          <ul className="space-y-1 text-[12px] leading-snug">
            {sent.map((v) => (
              <li key={`${v.videoId}-${v.at}`}>
                <span className="font-medium">{formatLabel(v.format)}</span> · take {v.render} · {whenWord(v.at)}
                <span className="block">
                  <VideoLink url={v.url} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * What one shipping format says of its own. Each field's placeholder is the words it would go out with if left
 * empty, so an empty field reads as "the shared ones" and not as a blank video. Closed until opened: most formats
 * go out with the shared words, and a long form of them per format would bury the panel.
 */
function FormatWords({ format, overridden, words, shared, onChange }: { format: string; overridden: boolean; words: DeliveryMetadata | undefined; shared: DeliveryMetadata; onChange: (words: { title?: string; description?: string; tags?: string[] } | null) => void }) {
  const label = formatLabel(format);
  return (
    <details className="group px-2.5 py-1.5 text-xs">
      <summary className="flex cursor-pointer items-center gap-2">
        <span>{label}</span>
        {overridden && <span className="text-[12px] text-muted-foreground">· own</span>}
      </summary>
      <div className="space-y-2 pt-2">
        <label className="block space-y-1">
          <span className="legend">Title for {label}</span>
          <Committed label={`Title for ${label}`} value={words?.title ?? ""} placeholder={shared.title} onCommit={(title) => onChange({ title })} />
        </label>
        <label className="block space-y-1">
          <span className="legend">Description for {label}</span>
          <Committed area label={`Description for ${label}`} value={words?.description ?? ""} placeholder={shared.description} onCommit={(description) => onChange({ description })} />
        </label>
        <label className="block space-y-1">
          <span className="legend">Tags for {label}</span>
          <Committed label={`Tags for ${label}`} value={(words?.tags ?? []).join(", ")} placeholder={shared.tags.join(", ") || "tag, tag, tag"} onCommit={(text) => onChange({ tags: tagsOf(text) })} />
        </label>
        {overridden && (
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => onChange(null)}>
            Use the shared ones
          </Button>
        )}
      </div>
    </details>
  );
}

/** A take that is the one its composition ships in its format. */
export function ShipsBadge({ className }: { className?: string }) {
  return (
    <span className={className ?? "inline-flex shrink-0 items-center gap-1 rounded-full border border-ok/50 px-1.5 text-[12px] leading-4 text-ok"} title="Chosen">
      <Ship aria-hidden className="size-2.5" /> Chosen
    </span>
  );
}
