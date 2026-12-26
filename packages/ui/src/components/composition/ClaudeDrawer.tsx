import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, AtSign, Bot, ChevronRight, Ellipsis, Loader2, Play, RotateCcw, SendHorizontal, Sparkles, Square, Undo2, Wrench } from "lucide-react";
import type { AgentJob, ComposeJob, Conversation, ConversationEntry, Mention, ViewContext } from "@homestudio/contract/api";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { useDroppable } from "@dnd-kit/core";
import { AgentFailure } from "@/components/AgentReason";
import { Button as PartButton } from "@/components/parts";
import { api, ApiError, explain } from "@/lib/api";
import { assistantWord, saidOf, useAgents } from "@/lib/assistant";
import { claudeHref } from "@/lib/route";
import { type LiveValue } from "@/lib/live-value";
import { cn } from "@/lib/utils";
import { PANEL, type Picked } from "@/views/claude-examples";
import { isPlan, turnsOf, type ChangeEntry } from "../studio/claude-changes";
import { changeWords } from "./change-words";
import { useStoredFlag } from "../studio/lanes";
import { atQuery, draggedMention, droppedMention, filterCandidates, insertMention, MENTION_DRAG, mentionsInText, sameMention } from "../studio/mentions";
import { useSimpleShow } from "../studio/studio-context";
import { MENTION_DROP, type DropData } from "../studio/timeline-dnd";
import { MentionBar, MentionChip, MentionPicker } from "./MentionChips";

/**
 * Claude on the composition page (issue #51): a conversation, run by the engine in the background in
 * the composition's folder with HomeStudio's composition tools. The drawer only shows it, so closing
 * it or reloading the page leaves Claude working. Each message is sent with what the page shows: the
 * playhead and the picked shot or cue. The first is also told the whole timeline, so Claude starts
 * on the request without exploring. It docks in the inspector's column (T4.1). Each turn shows what it
 * changed as chips that find the change on the timeline (T4.2), with its tool calls folded behind Details,
 * and "Undo this turn" (T4.3); "Ask before big changes" has Claude plan first (D-3, T4.4); and the
 * composition's agent jobs are listed above the conversation (T4.6). With nothing said yet it offers four
 * requests that fit what is picked, and an answer that never came says why with one button (862).
 */

/** The conversation as the engine keeps it; its events update the same cache. */
export function useConversation(name: string) {
  return useQuery({ queryKey: ["conversation", name], queryFn: () => api.conversation(name) });
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** What Continue sends after a turn that stopped part way: the session still has everything it did. */
const CONTINUE = "You were stopped part way through. Carry on from where you stopped.";
/** What a plan's Go sends. */
const GO = "Go.";
/** "Ask before big changes", remembered per browser. */
const PLAN_FIRST_KEY = "homestudio.claude.plan-first";

/** What a message is sent with, in words: the playhead and what's picked. */
export function viewWords(view: ViewContext | null): string {
  if (!view) return "";
  const picked = view.picked ? (view.picked.kind === "cue" ? ` · ${view.picked.id}` : ` · scene ${view.picked.slot}`) : "";
  return `at ${r1(view.time)} s${picked}`;
}

/**
 * What the page gives the drawer to mention with (HomeStudio#114): the chips of the message being written
 * (the page keeps them, so a box drawn on the monitor can add one), what is picked now, what `@` offers, and
 * whether the monitor is waiting for a box to mention.
 */
export interface MentionControls {
  chips: Mention[];
  setChips: (update: (chips: Mention[]) => Mention[]) => void;
  picked: Mention[];
  candidates: Mention[];
  drawing: boolean;
  setDrawing: (on: boolean) => void;
}

/** The chips with `more` added, those already there not twice. */
export const withMentions = (chips: Mention[], more: Mention[]) => [...chips, ...more.filter((m) => !chips.some((c) => sameMention(c, m)))];

/** The kind of mention each set of examples is about. The words come first: picking them leaves their clip picked. */
const ABOUT = [["words", "words"], ["range", "range"], ["clip", "scene"]] as const satisfies readonly (readonly [Picked, Mention["kind"]])[];

/** Which examples fit what is picked, and the mentions one of them is sent with. */
export function pickedFor(picked: readonly Mention[]): { about: Picked; mentions: Mention[] } {
  for (const [about, kind] of ABOUT) {
    const mentions = picked.filter((m) => m.kind === kind);
    if (mentions.length) return { about, mentions };
  }
  return { about: "nothing", mentions: [] };
}

/** `view`: where the playhead is and what's picked, read as a message is sent. */
export function ClaudeDrawer({ name, view, onClose, mention, onShowChange }: { name: string; view: LiveValue<ViewContext>; onClose: () => void; mention: MentionControls; onShowChange?: (change: ChangeEntry) => void }) {
  const queryClient = useQueryClient();
  const query = useConversation(name);
  const conversation = query.data;
  const [text, setText] = useState("");
  // A comedian's show leaves out what only its maker reads: the model, its tools, the job queue and the terminal.
  const simpleShow = useSimpleShow();
  const [error, setError] = useState<string | null>(null);
  // The engine's words when it has no assistant to give the message to: said with the way on, not as an error.
  const [noAgent, setNoAgent] = useState<string | null>(null);
  const who = assistantWord(useAgents().data?.agents);
  const [sending, setSending] = useState(false);
  const [planFirst, setPlanFirst] = useStoredFlag(PLAN_FIRST_KEY, false);
  const input = useRef<HTMLTextAreaElement>(null);
  const { chips, setChips } = mention;
  // A timeline item (scene, cue, audio clip) let go over the drawer is a chip of the message (HomeStudio#188).
  const candidates = useRef(mention.candidates);
  candidates.current = mention.candidates;
  const drop = useDroppable({
    id: "claude-drawer",
    data: { accepts: MENTION_DROP, onDrop: (d) => d.mention && setChips((c) => withMentions(c, [draggedMention(d.mention!, candidates.current)])) } satisfies DropData,
  });
  // The `@…` being typed, and which of what it offers is on.
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const at = atQuery(text, caret);
  const options = at ? filterCandidates(mention.candidates, at.query).slice(0, 8) : [];
  // The `@` whose list was closed (a choice made, or Escape): it stays closed until a new `@` starts.
  const [closed, setClosed] = useState<number | null>(null);
  const picking = at !== null && options.length > 0 && at.from !== closed;

  useEffect(() => input.current?.focus(), []);

  const act = async (work: () => Promise<Conversation>) => {
    setError(null);
    setNoAgent(null);
    try {
      const answer = await work();
      // The engine also pushes each change, which can get here before this answer: a stop's answer still says "running" when its end is already shown.
      queryClient.setQueryData<Conversation>(["conversation", name], (now) => (now?.updatedAt && answer.updatedAt && now.updatedAt > answer.updatedAt ? now : answer));
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === "no_agent") setNoAgent(e.message);
      else setError(explain(e).detail);
      return false;
    }
  };
  const say = async (said: string, mentions: Mention[] = []) => {
    if (!said || sending || conversation?.running) return false;
    setSending(true);
    const ok = await act(() => api.tellClaude(name, { text: said, view: view.get(), ...(mentions.length ? { mentions } : {}), ...(planFirst ? { planFirst } : {}) }));
    setSending(false);
    if (ok && mentions.length) setChips(() => []);
    return ok;
  };
  const choose = (m: Mention) => {
    if (!at) return;
    const made = insertMention(text, at, caret, m.label ?? "@");
    setText(made.text);
    setChips((c) => withMentions(c, [m]));
    setClosed(at.from);
    setActive(0);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(made.caret, made.caret);
      setCaret(made.caret);
    });
  };
  const send = async () => {
    // A label written whole in the message counts as picked, as a chosen one does.
    const mentions = withMentions(chips, mentionsInText(text, mention.candidates));
    if (await say(text.trim(), mentions)) setText("");
  };
  /** "Queue as a job": the message as a compose brief, worked through by a session of its own beside this conversation. */
  const queue = async () => {
    const brief = text.trim();
    if (!brief || sending) return;
    setSending(true);
    setError(null);
    try {
      await api.compose({ composition: name, brief });
      setText("");
      await queryClient.invalidateQueries({ queryKey: ["agent-jobs"] });
    } catch (e) {
      setError(explain(e).detail);
    }
    setSending(false);
  };
  // Stable, so the message list doesn't draw again as the playhead moves.
  const sayNow = useRef(say);
  sayNow.current = say;
  /** Sends words that aren't in the box (an example, a message again); refused, they go into it, so nothing asked is lost. */
  const sendWords = async (said: string, mentions: Mention[]) => {
    if (await say(said, mentions)) return;
    setText((t) => t || said);
    setChips((c) => withMentions(c, mentions));
  };
  const sendNow = useRef(sendWords);
  sendNow.current = sendWords;
  const onAgain = useCallback((said: string, mentions: Mention[]) => void sendNow.current(said, mentions), []);
  const fits = pickedFor(mention.picked);
  const fitsNow = useRef(fits);
  fitsNow.current = fits;
  const chipsNow = useRef(chips);
  chipsNow.current = chips;
  const onExample = useCallback((ask: string) => void sendNow.current(ask, withMentions(chipsNow.current, fitsNow.current.mentions)), []);
  const onContinue = useCallback(() => void sayNow.current(CONTINUE), []);
  const onGo = useCallback(() => void sayNow.current(GO), []);
  /** A plan's "Change it": the words written so far go as the change; with none, the box is started for them. */
  const textNow = useRef(text);
  textNow.current = text;
  const onChangePlan = useCallback(() => {
    const written = textNow.current.trim();
    if (written) {
      void sayNow.current(`Change the plan: ${written}`).then((ok) => ok && setText(""));
      return;
    }
    setText("Change the plan: ");
    requestAnimationFrame(() => {
      input.current?.focus();
      const end = input.current?.value.length ?? 0;
      input.current?.setSelectionRange(end, end);
    });
  }, []);
  const showChange = useRef(onShowChange);
  showChange.current = onShowChange;
  const onChip = useCallback((c: ChangeEntry) => showChange.current?.(c), []);
  const onUndoTurn = useCallback((n: number) => void act(() => api.undoClaudeTurn(name, n)), [name]); // eslint-disable-line react-hooks/exhaustive-deps

  const running = conversation?.running ?? false;
  return (
    <aside
      ref={drop.setNodeRef}
      aria-label="Claude"
      className={cn("flex h-full min-h-0 flex-col bg-card", drop.isOver && "ring-2 ring-inset ring-primary")}
      // Something dragged here that carries a mention (an element picked on the picture) is a chip of the message.
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(MENTION_DRAG)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
      }}
      onDrop={(e) => {
        const m = droppedMention(e.dataTransfer.getData(MENTION_DRAG));
        if (!m) return;
        e.preventDefault();
        setChips((c) => withMentions(c, [m]));
      }}
    >
      <header className="flex items-center gap-2 border-b px-2 py-2">
        <Button size="sm" variant="ghost" className="h-7 gap-1 px-1.5 text-xs" onClick={onClose} title="Inspector" aria-label="Back to inspector">
          <ArrowLeft className="size-3.5" /> Inspector
        </Button>
        <Bot className="size-4 shrink-0 text-primary" />
        <span className="text-sm font-medium">Claude</span>
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" className="h-7" disabled={running || !conversation?.entries.length} onClick={() => void act(() => api.newConversation(name))} title="New conversation">
            <RotateCcw className="size-3.5" /> New
          </Button>
        </div>
      </header>

      <Jobs name={name} />
      <Messages name={name} conversation={conversation} loading={query.isLoading} sending={sending} who={who} about={fits.about} onExample={onExample} onAgain={onAgain} onContinue={onContinue} onGo={onGo} onChangePlan={onChangePlan} onChip={onChip} onUndoTurn={onUndoTurn} />

      <footer className="border-t p-3">
        {error && <p className="mb-2 text-xs text-destructive">{error}</p>}
        {noAgent && (
          <AgentFailure error={noAgent} who={who} edit={name} next={<PartButton disabled={!text.trim() || sending} onClick={() => void send()}>Try again</PartButton>} />
        )}
        <MentionBar chips={chips} onRemove={(i) => setChips((c) => c.filter((_, j) => j !== i))} />
        <div className="relative">
          {picking && <MentionPicker options={options} active={Math.min(active, options.length - 1)} onChoose={choose} onHover={setActive} />}
          <Textarea
            ref={input}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setActive(0);
              if (closed !== null && atQuery(e.target.value, e.target.selectionStart)?.from !== closed) setClosed(null);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (picking && !e.nativeEvent.isComposing) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  return setActive((a) => (a + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
                }
                if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  return choose(options[Math.min(active, options.length - 1)]!);
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  return setClosed(at!.from);
                }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            placeholder="Ask Claude"
            className="max-h-48 min-h-20 resize-none pr-20 text-sm"
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="absolute bottom-2 right-10 size-7 text-muted-foreground" title="More" aria-label="More">
                <Ellipsis className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {!simpleShow && (
                <>
                  {conversation?.model && <DropdownMenuLabel className="tc text-[12px] font-normal">{conversation.model}</DropdownMenuLabel>}
                  <DropdownMenuLabel className="tc text-[12px] font-normal">{mcpWords(conversation)}</DropdownMenuLabel>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem disabled={mention.picked.length === 0} onSelect={() => setChips((c) => withMentions(c, mention.picked))}>
                <AtSign /> Mention what's picked{mention.picked.length ? ` (${mention.picked.length})` : ""}
              </DropdownMenuItem>
              <DropdownMenuCheckboxItem checked={mention.drawing} onCheckedChange={mention.setDrawing}>
                Draw a box
              </DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={planFirst} onCheckedChange={setPlanFirst}>
                Ask before big changes
              </DropdownMenuCheckboxItem>
              {!simpleShow && (
                <DropdownMenuItem disabled={!text.trim() || sending} onSelect={() => void queue()}>
                  Queue as a job
                </DropdownMenuItem>
              )}
              {!simpleShow && conversation?.resume && <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(conversation.resume!)}>Copy terminal command</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
          {running ? (
            <Button aria-label="Stop Claude" size="icon" variant="outline" className="absolute bottom-2 right-2 size-7" onClick={() => void act(() => api.stopClaude(name))} title="Stop">
              <Square className="size-3.5 fill-current" />
            </Button>
          ) : (
            <Button aria-label="Send message" size="icon" className="absolute bottom-2 right-2 size-7" disabled={!text.trim() || sending} onClick={() => void send()} title="Send">
              {sending ? <Loader2 className="size-3.5 animate-spin" /> : <SendHorizontal className="size-3.5" />}
            </Button>
          )}
        </div>
      </footer>
    </aside>
  );
}

/** HomeStudio's MCP server as the session reported it. */
function mcpWords(conversation: Conversation | undefined): string {
  const status = conversation?.mcp.status ?? null;
  return status === "connected" ? `MCP · ${conversation!.mcp.tools.length} tools` : `MCP${status ? ` · ${status}` : ""}`;
}

interface TurnActions {
  /** Sends a message again, as it was. */
  onAgain: (text: string, mentions: Mention[]) => void;
  onContinue: () => void;
  onGo: () => void;
  onChangePlan: () => void;
  onChip: (change: ChangeEntry) => void;
  onUndoTurn: (n: number) => void;
}

/** An empty panel (862): four requests that fit what is picked, sent with one press, and how to take back what comes of them. */
function Empty({ name, who, about, sending, onExample }: { name: string; who: string; about: Picked; sending: boolean; onExample: (ask: string) => void }) {
  return (
    <div className="space-y-3 type-body">
      <h3 className="font-medium">{about === "nothing" ? "Try one of these" : `Try one of these on the ${about === "range" ? "range you marked" : `${about} you picked`}`}</h3>
      <ul aria-label="Examples" className="space-y-1.5">
        {PANEL[about].map(({ ask }) => (
          <li key={ask}>
            <PartButton className="h-auto w-full justify-start py-2 text-left font-normal whitespace-normal" disabled={sending} onClick={() => onExample(ask)}>
              {ask}
            </PartButton>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">{saidOf("One Undo under the answer takes back everything Claude did.", who)}</p>
      <p>
        <a href={claudeHref(name)} className="text-primary underline underline-offset-4">More in Work with Claude</a>
      </p>
    </div>
  );
}

const Messages = memo(function Messages({ name, conversation, loading, sending, who, about, onExample, ...actions }: { name: string; conversation: Conversation | undefined; loading: boolean; sending: boolean; who: string; about: Picked; onExample: (ask: string) => void } & TurnActions) {
  const scroller = useRef<HTMLDivElement>(null);
  const count = conversation?.entries.length ?? 0;
  const last = conversation?.entries.at(-1);
  // Keeps the newest in view as it streams in, unless the owner has scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [count, last, conversation?.running]);
  // Opened on a conversation, it starts at its newest turn once its entries are read (they come after the drawer opens).
  const arrived = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el || arrived.current || count === 0) return;
    arrived.current = true;
    el.scrollTop = el.scrollHeight;
  }, [count]);

  return (
    <div ref={scroller} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
      {loading && <p className="text-xs text-muted-foreground">Reading the conversation…</p>}
      {conversation && count === 0 && !conversation.running && (
        <Empty name={name} who={who} about={about} sending={sending} onExample={onExample} />
      )}
      {conversation &&
        turnsOf(conversation.entries).map((turn, i, all) => (
          <Turn key={`${turn.n}-${turn.entries[0]?.at}`} n={turn.n} entries={turn.entries} last={i === all.length - 1} running={conversation.running} sending={sending} edit={name} who={who} kept={conversation.sessionId !== null} {...actions} />
        ))}
      {conversation?.running && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Claude is working…
        </p>
      )}
    </div>
  );
});

/**
 * One message and its answer: Claude's words, its tool calls folded behind Details, the changes it made as
 * chips that find them on the timeline, then its end with "Undo this turn". A numbered plan answered to a
 * message sent with "Ask before big changes" offers Go and Change it.
 */
function Turn({ n, entries, last, running, sending, edit, who, kept, onAgain, onContinue, onGo, onChangePlan, onChip, onUndoTurn }: { n: number; entries: ConversationEntry[]; last: boolean; running: boolean; sending: boolean; edit: string; who: string; /** Its session can be gone on with. */ kept: boolean } & TurnActions) {
  const ask = entries.find((e): e is Extract<ConversationEntry, { kind: "user" }> => e.kind === "user");
  const tools = entries.filter((e): e is Extract<ConversationEntry, { kind: "tool" }> => e.kind === "tool");
  const changes = entries.filter((e): e is ChangeEntry => e.kind === "change");
  const end = entries.find((e): e is Extract<ConversationEntry, { kind: "end" }> => e.kind === "end");
  const words = entries.filter((e): e is Extract<ConversationEntry, { kind: "text" }> => e.kind === "text");
  const live = last && running;
  const plan = last && !running && !!ask?.planFirst && !!end?.ok && changes.length === 0 && words.some((w) => isPlan(w.text));
  const undoable = !!end?.before && !!end.after && end.before !== end.after;
  // Something was done before it failed: going on keeps that, where the message again would do it twice.
  const begun = kept && !end?.undone && entries.some((e) => e.kind === "tool" || e.kind === "text" || e.kind === "change");
  return (
    <div className="space-y-2" data-turn={n}>
      {ask && <Entry entry={ask} />}
      {words.map((w, i) => (
        <Entry key={`${i}-${w.at}`} entry={w} />
      ))}
      {tools.length > 0 && <Details tools={tools} live={live} />}
      {changes.length > 0 && (
        <div className="flex flex-wrap gap-1" aria-label="What Claude changed">
          {changes.map((c, i) => (
            <button
              key={`${i}-${c.at}`}
              type="button"
              onClick={() => onChip(c)}
              title={c.subject}
              className={cn("tc flex max-w-full items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[12px] text-primary transition-colors hover:bg-primary/20", end?.undone && "line-through opacity-60")}
            >
              <Sparkles className="size-3 shrink-0" />
              <span className="truncate">{changeWords(c.subject)}</span>
            </button>
          ))}
        </div>
      )}
      {plan && (
        <div className="flex items-center gap-2">
          <Button size="sm" className="h-7" disabled={sending} onClick={onGo} title="Go">
            <Play className="size-3.5" /> Go
          </Button>
          <Button size="sm" variant="outline" className="h-7" disabled={sending} onClick={onChangePlan}>
            Change it
          </Button>
        </div>
      )}
      {end?.ok && <Entry entry={end} />}
      {end && !end.ok && (
        <AgentFailure
          error={end.error ?? ""}
          who={who}
          edit={edit}
          next={
            last && !running && (begun || ask) ? (
              <PartButton disabled={sending} onClick={() => (begun ? onContinue() : onAgain(ask!.text, ask!.mentions ?? []))}>
                {begun ? "Continue" : "Try again"}
              </PartButton>
            ) : undefined
          }
        />
      )}
      {end && undoable && (
        <div className="flex justify-end">
          {end.undone ? (
            <span className="tc text-[12px] text-muted-foreground">Turn undone</span>
          ) : (
            <PartButton disabled={running} onClick={() => onUndoTurn(n)}>
              <Undo2 className="size-3.5" /> Undo this turn
            </PartButton>
          )}
        </div>
      )}
    </div>
  );
}

/** A turn's tool calls, folded: the newest one's name shows while it runs. */
function Details({ tools, live }: { tools: Extract<ConversationEntry, { kind: "tool" }>[]; live: boolean }) {
  const [open, setOpen] = useState(false);
  const newest = tools.at(-1)!;
  return (
    <div className="text-xs">
      <button type="button" className="tc flex items-center gap-1 text-[12px] text-muted-foreground hover:text-foreground" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        Details · {tools.length} tool {tools.length === 1 ? "call" : "calls"}
        {live && newest.result === null && (
          <>
            <Loader2 className="ml-1 size-3 animate-spin" /> {toolName(newest).name}
          </>
        )}
      </button>
      {open && (
        <div className="mt-1 space-y-1">
          {tools.map((t) => (
            <ToolCall key={t.id} entry={t} />
          ))}
        </div>
      )}
    </div>
  );
}

const LIVE_JOB: readonly AgentJob["state"][] = ["queued", "running", "checking"];

/** This composition's compose jobs (T4.6): their state, Cancel while they run, their summary and changes once done. */
function Jobs({ name }: { name: string }) {
  const queryClient = useQueryClient();
  const jobs = useQuery({
    queryKey: ["agent-jobs"],
    queryFn: api.agentJobs,
    retry: false,
    refetchInterval: (q) => ((q.state.data ?? []).some((j) => LIVE_JOB.includes(j.state)) ? 2500 : false),
  });
  const mine = (jobs.data ?? []).filter((j): j is ComposeJob => j.kind === "compose" && j.input.composition === name);
  const [open, setOpen] = useState(true);
  const [error, setError] = useState<string | null>(null);
  if (mine.length === 0) return null;
  const live = mine.filter((j) => LIVE_JOB.includes(j.state)).length;
  const cancel = async (id: string) => {
    setError(null);
    try {
      await api.cancelAgentJob(id);
    } catch (e) {
      setError(explain(e).detail);
    }
    await queryClient.invalidateQueries({ queryKey: ["agent-jobs"] });
  };
  return (
    <section aria-label="Jobs" className="border-b px-3 py-2">
      <button type="button" className="legend flex w-full items-center gap-1.5" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <ChevronRight className={cn("size-3 transition-transform", open && "rotate-90")} />
        Jobs
        <span className="tc text-[12px] font-normal normal-case text-muted-foreground">
          {mine.length}
          {live ? ` · ${live} running` : ""}
        </span>
      </button>
      {open && (
        <ul className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1 [scrollbar-width:thin]">
          {error && <li className="text-xs text-destructive">{error}</li>}
          {mine.slice(0, 6).map((job) => (
            <li key={job.id} className="rounded-md border bg-background/40 px-2 py-1.5 text-xs">
              <div className="flex items-center gap-2">
                <JobState state={job.state} />
                <span className="min-w-0 flex-1 truncate" title={job.input.brief}>
                  {job.input.brief}
                </span>
                {LIVE_JOB.includes(job.state) && (
                  <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[12px]" onClick={() => void cancel(job.id)} title="Stop">
                    Cancel
                  </Button>
                )}
              </div>
              {job.state === "done" && job.result && (
                <div className="mt-1 space-y-1 text-[12px]">
                  <p className="text-muted-foreground">{job.result.summary}</p>
                  {job.result.changes.length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-4">
                      {job.result.changes.map((c, i) => (
                        <li key={i} title={c.why}>
                          {c.what}
                        </li>
                      ))}
                    </ul>
                  )}
                  {job.result.missingShots.length > 0 && <p className="text-amber-500">To film: {job.result.missingShots.map((m) => m.what).join("; ")}</p>}
                </div>
              )}
              {(job.state === "failed" || job.state === "cancelled") && job.error && (
                <p className="mt-1 line-clamp-3 text-[12px] text-destructive" title={job.error}>
                  {job.error}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function JobState({ state }: { state: AgentJob["state"] }) {
  const tone = state === "done" ? "border-emerald-500/40 text-emerald-500" : state === "failed" ? "border-destructive/40 text-destructive" : state === "cancelled" ? "text-muted-foreground" : "border-primary/40 text-primary";
  return (
    <span className={cn("tc flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-[12px]", tone)}>
      {LIVE_JOB.includes(state) && <Loader2 className="size-2.5 animate-spin" />}
      {state}
    </span>
  );
}

function Entry({ entry }: { entry: ConversationEntry }) {
  if (entry.kind === "user")
    return (
      <div className="ml-8 flex flex-col items-end gap-0.5">
        <div className="whitespace-pre-wrap rounded-lg rounded-br-sm bg-primary/15 px-3 py-2 text-sm">{entry.text}</div>
        {!!entry.mentions?.length && (
          <div className="flex flex-wrap justify-end gap-1" aria-label="Mentions">
            {entry.mentions.map((m, i) => <MentionChip key={`${i}-${m.label}`} mention={m} />)}
          </div>
        )}
        {entry.view && <span className="tc text-[12px] text-muted-foreground">{viewWords(entry.view)}</span>}
      </div>
    );
  if (entry.kind === "text") return <div className="whitespace-pre-wrap text-sm leading-relaxed">{prose(entry.text)}</div>;
  if (entry.kind === "tool") return <ToolCall entry={entry} />;
  if (entry.kind === "change") return null;
  return (
    <div className="tc flex items-center gap-2 text-[12px] text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      <span className="max-w-[85%] whitespace-pre-wrap text-center">
        {`done${entry.seconds !== null ? ` in ${entry.seconds} s` : ""}${entry.costUsd !== null ? ` · $${entry.costUsd.toFixed(3)}` : ""}`}
      </span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}

/** A tool's name for people: HomeStudio's without its prefix, a shell command as the command. */
function toolName(entry: Extract<ConversationEntry, { kind: "tool" }>): { name: string; detail: string } {
  if (entry.name.startsWith("mcp__homestudio__")) return { name: `homestudio · ${entry.name.slice("mcp__homestudio__".length)}`, detail: entry.input === "{}" ? "" : entry.input };
  if (entry.name === "Bash") {
    try {
      return { name: "shell", detail: String((JSON.parse(entry.input) as { command?: string }).command ?? entry.input) };
    } catch {
      return { name: "shell", detail: entry.input };
    }
  }
  try {
    const input = JSON.parse(entry.input) as { file_path?: string; pattern?: string };
    if (input.file_path || input.pattern) return { name: entry.name, detail: String(input.file_path ?? input.pattern) };
  } catch {
    /* cut short: shown as it is */
  }
  return { name: entry.name, detail: entry.input };
}

function ToolCall({ entry }: { entry: Extract<ConversationEntry, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  const { name, detail } = toolName(entry);
  return (
    <div className="rounded-md border bg-background/40 text-xs">
      <button type="button" className="flex w-full items-center gap-1.5 px-2 py-1 text-left" onClick={() => setOpen((o) => !o)}>
        <ChevronRight className={cn("size-3 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        {entry.result === null ? <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" /> : <Wrench className={cn("size-3 shrink-0", entry.error ? "text-destructive" : "text-muted-foreground")} />}
        <span className="shrink-0 font-medium">{name}</span>
        <span className="tc truncate text-muted-foreground">{detail}</span>
      </button>
      {open && (
        <div className="tc space-y-1 border-t px-2 py-1.5 text-[12px]">
          <p className="whitespace-pre-wrap break-all text-muted-foreground">{entry.input}</p>
          {entry.result !== null && <p className={cn("whitespace-pre-wrap break-all", entry.error && "text-destructive")}>{entry.result || "(no output)"}</p>}
        </div>
      )}
    </div>
  );
}

/** Claude's words with their `code` and **bold** set; the rest as written. */
function prose(text: string): ReactNode[] {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g).map((part, i) =>
    part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
      <code key={i} className="tc rounded bg-muted px-1 py-px text-[0.85em]">
        {part.slice(1, -1)}
      </code>
    ) : part.startsWith("**") && part.endsWith("**") && part.length > 4 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      part
    ),
  );
}
