// The sections.claude prep module (HomeStudio map prep-recipes, ticket 162): splits a recording's words into sections
// with one Claude pass, and writes them as a segments track. What a section is (a bit, a topic, a feature) is the
// `prompt` param, never code here. A module is a plain command with no dependencies, so the few helpers it shares with
// the contract's `trackLines` are written out again below; test/prep-sections.test.ts holds the two to the same lines.
import { spawn } from "node:child_process";
import path from "node:path";

const EPS = 1e-9;
/** Seconds kept after a snapped section's laugh (or its closer, with none) where no one talks in them (afterLaugh). */
const BREATH = 1;
/** Seconds a section starts before its first word is heard. */
const PAD = 0.15;
const r3 = (x) => Math.round(x * 1000) / 1000;
const byStart = (a, b) => a.start - b.start || a.end - b.end;

/** A problem with the agent's answer or the request: the step fails with this message and nothing else is written. */
export class SectionsError extends Error {}

// ---- the transcript as numbered lines -----------------------------------------------------------------------------

const clock = (t) => {
  const s = Math.floor(t);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/** Words cut into sentences: at a word ending in . ? ! … once past it, a pause of `gap` seconds, or another speaker. */
export function sentencesOf(words, gap = 1) {
  const out = [];
  let cur = [];
  const flush = () => {
    if (cur.length === 0) return;
    out.push({ n: out.length + 1, start: cur[0].start, end: cur[cur.length - 1].end, speaker: cur[0].speaker, words: cur });
    cur = [];
  };
  for (const w of words) {
    const last = cur[cur.length - 1];
    if (last && (w.speaker !== last.speaker || w.start - last.end >= gap)) flush();
    cur.push(w);
    if (/[.?!…]["')\]]*$/.test(w.text)) flush();
  }
  flush();
  return out;
}

/**
 * The sentences as `12 3:41 Heckler: …`, and the spans of each marker handle written into the text where they begin as
 * `[HANDLE n s]` (n the span's place among that handle's spans, s its length): after the last word that began before it.
 */
export function linesOf(words, markers = [], opts = {}) {
  const sentences = sentencesOf(words, opts.gap);
  const after = new Map();
  const index = new Map(words.map((w, i) => [w, i]));
  for (const { handle, spans } of markers) {
    [...spans].sort(byStart).forEach((s, i) => {
      let lo = 0;
      let hi = words.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (words[mid].start < s.start - EPS) lo = mid + 1;
        else hi = mid;
      }
      const list = after.get(lo - 1) ?? [];
      list.push({ at: s.start, text: `[${handle.toUpperCase()} ${i + 1} ${r3(Math.round((s.end - s.start) * 10) / 10)}s]` });
      after.set(lo - 1, list);
    });
  }
  const mark = (i) =>
    (after.get(i) ?? [])
      .sort((a, b) => a.at - b.at)
      .map((m) => ` ${m.text}`)
      .join("");
  const lines = sentences.map((s, k) => {
    let text = k === 0 ? mark(-1).trim() : "";
    for (const w of s.words) text += `${text ? " " : ""}${w.text}${mark(index.get(w))}`;
    const who = s.speaker === undefined ? "" : `${opts.names?.[s.speaker] ?? s.speaker}: `;
    return `${s.n} ${clock(s.start)} ${who}${text.trim()}`;
  });
  return { sentences, lines };
}

/** The speaker of each word: the label of the speakers segments it overlaps most, `room` when none does. */
export function withSpeakers(words, segments) {
  return words.map((w) => {
    const by = new Map();
    for (const s of segments) {
      const o = Math.min(w.end, s.end) - Math.max(w.start, s.start);
      if (o > 0) by.set(s.label, (by.get(s.label) ?? 0) + o);
    }
    let speaker = "room";
    let most = 0;
    for (const [label, o] of by) if (o > most) [speaker, most] = [label, o];
    return { ...w, speaker };
  });
}

// ---- what the module reads ---------------------------------------------------------------------------------------

/** The words of a transcript body (`{ words }`) or a bare list of them, in time order, each with text, start and end. */
export function wordsOf(body) {
  const list = Array.isArray(body) ? body : body?.words;
  if (!Array.isArray(list)) throw new SectionsError("The words input is not a transcript: it has no list of words.");
  const words = list.filter((w) => w && typeof w.text === "string" && Number.isFinite(w.start) && Number.isFinite(w.end));
  return words.sort((a, b) => a.start - b.start);
}

/** Spans (a saved query's answer, or an events track's body): the ones with a start and an end, in time order. */
export function spansOf(body) {
  if (!Array.isArray(body)) throw new SectionsError("The spans input is not a list of spans.");
  return body.filter((s) => s && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start).sort(byStart);
}

/**
 * `own` spans with `more`, another recording's in this one's seconds (a room recorder's laughter, mapped through its sync offset, two-new-shows
 * 424), as one list: spans that overlap are one span. With no `more`, `own` as it is.
 */
export function withMore(own, more) {
  if (!Array.isArray(more) || more.length === 0) return own;
  const out = [];
  for (const s of spansOf([...own, ...more])) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end + EPS) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

// ---- the question ------------------------------------------------------------------------------------------------

/**
 * The bill as typed, `host: Nathan; comedians: Juni, Kira, Rocco, Ben` (the host's key may be host, MC or emcee): the host's name and the
 * comedians', or null when it is not in that shape, and then it is told to Claude as written.
 */
export function castOf(text) {
  const bill = { host: null, comedians: [] };
  for (const part of String(text ?? "").split(/[;\n]/)) {
    const m = /^\s*([^:]+):\s*(.+?)\s*$/.exec(part);
    if (!m) continue;
    const names = m[2].split(/\s*,\s*|\s+and\s+/).filter(Boolean);
    if (/^(the )?(host|mc|emcee)$/i.test(m[1].trim())) bill.host = names[0] ?? null;
    else if (/^(the )?(comedians?|acts?|performers?|bill)$/i.test(m[1].trim())) bill.comedians.push(...names);
    else return null;
  }
  return bill.host || bill.comedians.length > 0 ? bill : null;
}

/** What the performer line says more when the bill is given: its spellings, the garbled introduction, and that the host also speaks before the take's first introduction. */
const billLine = (cast) => {
  const bill = castOf(cast);
  const who = bill ? `${bill.host ? `the host is ${bill.host} (write "host" for them)` : ""}${bill.host && bill.comedians.length > 0 ? "; " : ""}${bill.comedians.length > 0 ? `the comedians are ${bill.comedians.join(", ")}` : ""}` : String(cast).trim();
  return ` The bill of this gig: ${who}. Write a comedian exactly as the bill spells them, never as the transcript does: the transcript garbles names, so map a garbled introduction to the closest name on the bill, and never write "comedian 1" or "comedian 2" for someone on it. The transcript may be only part of the gig, so not every name on the bill comes up in it. A comedian is on only after the host has brought them up in this transcript: the host is whoever brings up the comedians, and every line before the first introduction in this transcript is the host's, also when it is a long stretch of the host's own material (it is not the tail of a comedian's turn).`;
};

/** The text sent to the agent: what a section is, how to read the lines, the answer's shape, and the lines. */
export function promptFor({ prompt, label, kinds, handle, lines, minSeconds, maxSeconds, hasSpeakers, performer, cast, nested }) {
  const out = [
    `You are splitting a transcript into sections. Each section is a ${label}.`,
    "",
    `What a ${label} is here: ${prompt.trim()}`,
    "",
    'The transcript is one numbered line per sentence: "<number> <m:ss> text", with "<speaker>: " in front of the text where the speaker is known.' +
      (hasSpeakers ? " Read who is speaking: an exchange between speakers is a different thing from one person talking." : ""),
  ];
  if (handle) out.push(`A marker such as [${handle.toUpperCase()} 3 2.5s] is written into the text where a ${handle} begins: it is the 3rd one in the recording and lasts 2.5 s.`);
  if (kinds.length > 0) out.push(`Give each ${label} one kind, exactly one of: ${kinds.map((k) => JSON.stringify(k)).join(", ")}.`);
  else out.push(`Give each ${label} a short kind of your own (one or two words).`);
  if (minSeconds > 0 || maxSeconds > 0) out.push(`A ${label} lasts ${minSeconds > 0 ? `at least ${minSeconds} s` : ""}${minSeconds > 0 && maxSeconds > 0 ? " and " : ""}${maxSeconds > 0 ? `at most ${maxSeconds} s` : ""}; the time of each line is in front of it.`);
  out.push(
    "",
    "Answer with one JSON object and nothing else: no prose and no code fence. Its shape:",
    `{"sections":[{"start":12,"end":18,"title":"…","kind":"…","tags":["…"],"callbackTo":null,"closer":18,"standsAlone":true${performer ? ',"performer":"…"' : ""}}]}`,
    "",
    nested
      ? `- start and end are line numbers, both included. The ${label}s are in order of their start. One may lie wholly inside another (a whole and a part of it), and both are given; otherwise they do not overlap. A line that belongs to none is left out.`
      : `- start and end are line numbers, both included. The ${label}s are in order and do not overlap: each one starts after the one before it ends. A line that belongs to none is left out.`,
    "- title: a short, specific name for it, in the language of the transcript.",
    "- tags: up to five lowercase words for what it is about.",
    "- closer: the number of the line where it lands (its payoff or its last important line), from start to end.",
    `- callbackTo: the position, counting from 1 in your list, of an earlier ${label} that this one refers back to, or null.`,
    `- standsAlone: true when someone who heard only this ${label}, lifted out of the whole, would follow it.`,
    ...(performer ? [`- performer: ${performer.trim()}${cast && cast.trim() ? billLine(cast) : ""}`] : []),
    // With no performer line the cast is still who is in it: titles spell names as it does.
    ...(!performer && cast && cast.trim() ? ["", `Who is in it: ${cast.trim()}. Write a name exactly as it is spelled here, never as the transcript garbles it.`] : []),
    "",
    "TRANSCRIPT",
    ...lines,
  );
  return out.join("\n");
}

// ---- the agent ---------------------------------------------------------------------------------------------------

/** Which agent a command runs, by its file's name, as the engine tells them (agent/scan.ts); anything unknown takes Claude Code's arguments. */
const kindOf = (command) => {
  const base = path.basename(command).toLowerCase();
  return base.startsWith("codex") ? "codex" : base.startsWith("agy") || base.includes("antigravity") ? "agy" : "claude";
};

/**
 * How each agent is asked once and prints its answer: its arguments after the command's own words, whether the prompt goes in
 * on stdin (agy takes it as an argument only), and how its answer is read. Claude Code: the whole answer as one JSON object, no
 * tools, nothing kept of the session. Codex: no shell, no apps, a sandbox that writes nothing, nothing kept. agy has no such
 * limits to ask for, which its line in Setup says.
 */
const AGENTS = {
  claude: { args: (words) => [...words, "-p", "--output-format", "json", "--tools", "", "--no-session-persistence"], stdin: true, read: textOf },
  codex: {
    args: (words) => ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--ignore-rules", "-c", "sandbox_mode=read-only", "-c", "approval_policy=never", "-c", "web_search=disabled", "--disable", "apps", "--disable", "plugins", "--disable", "shell_tool", ...words, "-"],
    stdin: true,
    read: codexText,
  },
  agy: { args: (words, prompt) => [...words, "-p", prompt, "--output-format", "stream-json", "--dangerously-skip-permissions"], stdin: false, read: agyText },
};

/** Claude's names for its models, which a step's `model` param may use. */
const CLAUDE_MODEL = /^(haiku|sonnet|opus)$/;

/**
 * One non-interactive call of the agent CLI: `tools.agent` is the command as a list of words (the engine's has `--model` and
 * its config's model after it), and what a run adds is its agent's own (AGENTS). A `model` given (the step's param) is used in
 * place of the one the command names; one of Claude's names means nothing to another agent, which keeps its own. The prompt
 * is sent on stdin, so a long transcript is not an argument. The agent's account comes in the module's own environment, which
 * the child inherits. Resolves with what the agent said, as text.
 */
export function askAgent(agent, prompt, { model, signal } = {}) {
  return new Promise((resolve, reject) => {
    const kind = kindOf(agent[0]);
    const words = agent.slice(1);
    if (model && (kind === "claude" || !CLAUDE_MODEL.test(model))) {
      const named = words.indexOf("--model");
      if (named >= 0) words.splice(named, 2);
      words.push("--model", model);
    }
    const { args, stdin, read } = AGENTS[kind];
    const child = start(agent[0], args(words, prompt), { stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"], signal });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr = (stderr + c).slice(-4000)));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(prompt);
    child.on("error", (error) => reject(new SectionsError(`The agent could not be started (${agent[0]}): ${error.message}`)));
    child.on("close", (code) => {
      const tail = stderr.trim() ? ` It said: ${stderr.trim().split("\n").slice(-6).join(" / ").slice(-500)}` : "";
      if (code !== 0 && stdout.trim() === "") return reject(new SectionsError(`The agent ended with code ${code} and no answer.${tail}`));
      try {
        resolve(read(stdout, code, tail));
      } catch (error) {
        reject(error);
      }
    });
  });
}

/** Starts the agent. npm puts Codex and Claude Code on Windows as a .cmd, which only a shell starts: every word is quoted for it. */
function start(command, args, options) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return spawn(command, args, options);
  return spawn(`"${command}"`, args.map((a) => (/^[\w.:=\\/-]+$/.test(a) ? a : `"${a.replaceAll('"', '\\"')}"`)), { ...options, shell: true, windowsHide: true });
}

/** The JSON objects printed one a line. */
const eventsOf = (stdout) =>
  stdout.split("\n").flatMap((line) => {
    try {
      const event = JSON.parse(line);
      return event && typeof event === "object" ? [event] : [];
    } catch {
      return [];
    }
  });

/** Codex's last words, from its events; an `error` it got over doesn't count, one that ended the turn does. */
function codexText(stdout, code, tail) {
  const events = eventsOf(stdout);
  const said = events.findLast((e) => e.type === "item.completed" && e.item?.type === "agent_message")?.item.text;
  if (events.some((e) => e.type === "turn.completed") && typeof said === "string") return said;
  const why = events.findLast((e) => e.type === "turn.failed" || e.type === "error");
  if (why) throw new SectionsError(`The agent failed: ${why.error?.message ?? why.message ?? "an error"}`);
  throw new SectionsError(`The agent ended with code ${code} and no answer.${tail}`);
}

/** agy's answer, from its `result` event. */
function agyText(stdout, code, tail) {
  const result = eventsOf(stdout).findLast((e) => e.event === "result")?.result;
  if (result?.status === "ERROR") throw new SectionsError(`The agent failed: ${result.error || result.response || "an error"}`);
  if (typeof result?.response === "string" && result.response.trim()) return result.response;
  throw new SectionsError(`The agent ended with code ${code} and no answer.${tail}`);
}

/** What the agent said: the `result` of the CLI's JSON object, or the output itself when it is not one. */
function textOf(stdout, code, tail) {
  let value;
  try {
    value = JSON.parse(stdout);
  } catch {
    return stdout;
  }
  const result = Array.isArray(value) ? value.findLast((e) => e && e.type === "result") : value;
  if (result && typeof result === "object" && result.type === "result") {
    if (result.is_error || (result.subtype && result.subtype !== "success")) throw new SectionsError(`The agent failed: ${typeof result.result === "string" && result.result ? result.result : (result.subtype ?? "an error")}`);
    if (typeof result.result === "string") return result.result;
    if (result.structured_output !== undefined) return JSON.stringify(result.structured_output);
  }
  if (code !== 0) throw new SectionsError(`The agent ended with code ${code}.${tail}`);
  return stdout;
}

/** The JSON object an answer holds: the text as it is, inside a code fence, or between its first brace and its last. */
export function jsonOf(text) {
  const tries = [text.trim()];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fenced) tries.push(fenced[1].trim());
  const open = text.indexOf("{");
  const close = text.lastIndexOf("}");
  if (open >= 0 && close > open) tries.push(text.slice(open, close + 1));
  for (const t of tries) {
    try {
      return JSON.parse(t);
    } catch {
      /* the next way of reading it */
    }
  }
  throw new SectionsError(`The agent's answer is not JSON. It began: ${JSON.stringify(text.trim().slice(0, 200))}`);
}

// ---- the answer, checked -----------------------------------------------------------------------------------------

/** Who is on stage for a section: the name as the host gave it, "host" for the host (or "MC", or the host's name on the bill) however it is written, null when none is given. */
const performerOf = (v, host = null) => {
  const name = typeof v === "string" ? v.trim() : "";
  return name === "" ? null : /^(host|mc|emcee)$/i.test(name) || (host && name.toLowerCase() === host.toLowerCase()) ? "host" : name;
};

/**
 * The answer's sections checked against the transcript's lines, in order. Anything that can't be a section of this
 * transcript fails with a message naming it: a line out of range, an empty title, a kind that is not allowed, two sections
 * that overlap. A `callbackTo` that does not point to an earlier section is left out, and said in `notes`.
 */
export function checkAnswer(answer, { sentences, kinds, cast, nested = false }) {
  const host = castOf(cast)?.host ?? null;
  const list = Array.isArray(answer) ? answer : answer?.sections;
  if (!Array.isArray(list)) throw new SectionsError('The agent\'s answer has no "sections" list.');
  const N = sentences.length;
  const notes = [];
  const sections = list.map((raw, i) => {
    const at = `Section ${i + 1} of the agent's answer`;
    if (!raw || typeof raw !== "object") throw new SectionsError(`${at} is not an object.`);
    const { start, end } = raw;
    if (!Number.isInteger(start) || !Number.isInteger(end)) throw new SectionsError(`${at} has no whole start and end line numbers (it says ${JSON.stringify(start)} to ${JSON.stringify(end)}).`);
    if (start < 1 || end > N || start > end) throw new SectionsError(`${at} runs from line ${start} to line ${end}, and the transcript has lines 1 to ${N}.`);
    if (typeof raw.title !== "string" || raw.title.trim() === "") throw new SectionsError(`${at} (lines ${start} to ${end}) has no title.`);
    if (typeof raw.kind !== "string" || raw.kind.trim() === "") throw new SectionsError(`${at} (lines ${start} to ${end}) has no kind.`);
    if (kinds.length > 0 && !kinds.includes(raw.kind)) throw new SectionsError(`${at} (lines ${start} to ${end}) has the kind ${JSON.stringify(raw.kind)}, and the allowed kinds are ${kinds.map((k) => JSON.stringify(k)).join(", ")}.`);
    const closer = Number.isInteger(raw.closer) && raw.closer >= start && raw.closer <= end ? raw.closer : end;
    if (raw.closer !== undefined && raw.closer !== null && closer !== raw.closer) notes.push(`${at}: its closer line ${JSON.stringify(raw.closer)} is outside its lines, so its last line stands for it.`);
    const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((t) => typeof t === "string" && t.trim() !== "").map((t) => t.trim().toLowerCase()))].slice(0, 8) : [];
    return { position: i + 1, startLine: start, endLine: end, title: raw.title.trim(), kind: raw.kind.trim(), tags, closer, standsAlone: raw.standsAlone === true, callbackTo: raw.callbackTo ?? null, performer: performerOf(raw.performer, host) };
  });
  // A whole comes before the parts that start on its first line.
  const ordered = [...sections].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine);
  const said = (s) => `${s.position} (lines ${s.startLine} to ${s.endLine}, ${JSON.stringify(s.title)})`;
  for (let i = 1; i < ordered.length; i++) {
    const b = ordered[i];
    if (!nested) {
      const a = ordered[i - 1];
      if (b.startLine <= a.endLine) throw new SectionsError(`Sections ${said(a)} and ${said(b)} overlap.`);
      continue;
    }
    // Nested: one that starts inside an earlier one must end inside it too.
    const a = ordered.slice(0, i).find((x) => b.startLine <= x.endLine && b.endLine > x.endLine);
    if (a) throw new SectionsError(`Sections ${said(a)} and ${said(b)} overlap, and neither lies inside the other.`);
  }
  // A callback points at an earlier section by its position in the answer, and is kept as that section's place in time.
  const place = new Map(ordered.map((s, i) => [s.position, i]));
  for (const s of ordered) {
    const to = s.callbackTo;
    s.callbackTo = null;
    if (to === null || to === undefined) continue;
    const target = Number.isInteger(to) ? place.get(to) : undefined;
    if (target === undefined || target >= place.get(s.position)) notes.push(`Section ${s.position}'s callbackTo ${JSON.stringify(to)} is not an earlier section, so it is left out.`);
    else s.callbackTo = target;
  }
  return { sections: ordered, notes };
}

// ---- time --------------------------------------------------------------------------------------------------------

/** The longest a word is plausibly said: 0.3 s and 0.1 s a letter. ponytail: letters, not sounds; "2026" said long starts late by up to its length. */
const longest = (w) => 0.3 + 0.1 * w.text.replace(/[^\p{L}\p{N}]/gu, "").length;

/**
 * When the i-th word of a line is heard to begin (ticket 438): its start, unless it lasts longer than it can be said, and
 * then that long before its end. A transcriber stretches a sentence's first words back over the pause or the laugh
 * before them; a stretched word that runs straight into the next one ends where that one is heard.
 */
function onsetOf(words, i) {
  const w = words[i];
  const n = words[i + 1];
  const stretched = w.end - w.start > longest(w);
  return Math.max(w.start, (stretched && n && n.start - w.end < 0.05 ? onsetOf(words, i + 1) : w.end) - longest(w));
}
/** Where a line is heard to begin: its first word's onset; a line given without its words, its start. */
const onsetOfLine = (x) => (x.words?.length ? onsetOf(x.words, 0) : x.start);
/** A line of at most three words that ends no sentence: split off its sentence by a pause or a speaker change, so a part of the line after it. */
const fragment = (x) => x.words?.length > 0 && x.words.length <= 3 && !/[.?!…]["')\]]*$/.test(x.words[x.words.length - 1].text);

/**
 * Where a section starts: its first line, with the fragments just before it (never a line of a section that ends
 * before it), PAD s before that line is heard: a transcriber's word starts late as often as the word before ends late.
 */
function startOf(s, sections, sentences) {
  const floor = Math.max(0, ...sections.filter((x) => x.endLine < s.startLine).map((x) => x.endLine));
  let k = s.startLine - 1;
  while (k > floor && fragment(sentences[k - 1])) k--;
  return Math.max(0, onsetOfLine(sentences[k]) - PAD);
}

/** Seconds past a laugh's end and its breath that a sentence someone talks over it with may still end in and be kept whole (two-new-shows 502). */
const RUN_ON = 1.5;
/** Seconds at most kept after the word an end is put after: half the pause after it, up to this. */
const TAIL = 0.15;
/** A pause between two words of one sentence this long or longer is a place to stop. */
const PAUSE = 0.4;
/** Seconds after a laugh's end the middle of the pause an end is put in lies in, and what a sentence or clause end counts more than a pause. */
const WINDOW = [0.2, 2];
const STOP = 0.5;
const stops = (text) => /[.?!…,;:]["')\]]*$/.test(text);

/**
 * Where a section ends after the laugh that ends at `laugh` (two-new-shows 502), given the sentences after its last line: never before the
 * laugh's end, never on a word. A breath after it when that falls in a pause between sentences or clauses, or a pause of PAUSE s. Else
 * someone talks over it: through that sentence when it ends within RUN_ON s of the breath's end, or else in the widest pause between
 * words around the next RUN_ON s; with half the pause after the word it stops on, at most TAIL s.
 */
function afterLaugh(laugh, closer, later) {
  // Each word where it is heard (onsetOf), after the closer's last; a line given without its words is one word.
  const words = [{ start: -Infinity, end: closer, text: ".", line: null }, ...later.flatMap((x) => (x.words?.length ? x.words.map((w, i) => ({ start: onsetOf(x.words, i), end: w.end, text: w.text, line: x })) : [{ start: x.start, end: x.end, text: ".", line: x }]))];
  const breath = laugh + BREATH;
  const j = words.findIndex((w) => w.end > breath + EPS);
  if (j < 0) return breath;
  const w = words[j];
  const b = words[j - 1];
  if (w.start >= breath - EPS && (!b || b.end <= laugh + EPS || b.line !== w.line || stops(b.text) || w.start - b.end >= PAUSE - EPS)) return breath;
  // After the word ending at `from`, with half the pause before the k-th word.
  const at = (from, k) => from + Math.min(TAIL, Math.max(0, (words[k]?.start ?? Infinity) - from) / 2);
  // What is being said there runs on to a sentence's end or a pause, whoever says it (a word given to the wrong speaker splits no sentence here).
  let e = j;
  while (e + 1 < words.length && !/[.?!…]["')\]]*$/.test(words[e].text) && words[e + 1].start - words[e].end < PAUSE - EPS) e++;
  const through = at(words[e].end, e + 1);
  if (words[e].end <= breath + RUN_ON + EPS) return through;
  let best = null;
  for (let k = 1; k < words.length && words[k - 1].end < laugh + WINDOW[1]; k++) {
    const from = Math.max(words[k - 1].end, laugh);
    const wide = words[k].start - from;
    const mid = (from + words[k].start) / 2;
    const score = wide + (stops(words[k - 1].text) ? STOP : 0);
    if (wide >= -EPS && mid >= WINDOW[0] + laugh && mid <= laugh + WINDOW[1] && (!best || score > best.score + EPS)) best = { score, from, k };
  }
  // ponytail: no word boundary there at all (one long word) runs through the sentence however long it is.
  return best ? at(best.from, best.k) : through;
}

/**
 * Sections as segments, in seconds. A section starts just before its first line and the fragments before it are heard (startOf) and ends at its last word; with `snap` it ends, instead,
 * after the last span heard during its last line or in the pause before the next line, and those that follow it within a breath (a laugh after the punchline is part of the bit), as
 * afterLaugh says: a breath after it, or through or into what someone says over it, never before it ends; with no laugh, its last word plus
 * the breath, never into the next sentence. Never past where the next section starts. With `kindInTitle` the title starts with the kind
 * ("round · …"); one longer than `flagSeconds` is marked attrs.long and its title ends "over <flagSeconds> s".
 */
export function segmentsOf(sections, { sentences, spans, snap, label, prefix, minSeconds, maxSeconds, flagSeconds = 0, kindInTitle = false }) {
  const segments = [];
  let snapped = 0;
  const starts = sections.map((s) => startOf(s, sections, sentences));
  sections.forEach((s, i) => {
    const last = sentences[s.endLine - 1];
    // The next section is the first that starts after this one's last line (a part nested inside it is not).
    const after = sections.findIndex((x, j) => j > i && x.startLine > s.endLine);
    const next = after >= 0 ? starts[after] : Infinity;
    let end = last.end;
    if (snap) {
      // The laugh after the closer (ticket 423): the end of the laugh heard in its last line or the pause after it, then as
      // afterLaugh says (ticket 502); with none, the closer's sentence end and BREATH s more, never on a word of the next sentence. Never past
      // the next section. The next sentence begins where its first word is heard, not where a stretched one says (ticket 438).
      const nextSentence = sentences[s.endLine] ? onsetOfLine(sentences[s.endLine]) : Infinity;
      // A laugh heard during the last line counts too, and one that begins within a breath of a laugh's end goes on with it (502).
      const ending = spans.filter((x) => x.start < nextSentence - EPS && x.end > last.start + EPS);
      let wanted = ending.length > 0 ? Math.max(...ending.map((x) => x.end)) : end;
      const laughs = ending.length > 0;
      if (laughs) for (const x of [...spans].sort(byStart)) if (x.start <= wanted + BREATH + EPS && x.end > wanted) wanted = x.end;
      wanted = Math.max(wanted, end);
      const bounded = Math.max(end, Math.min(laughs ? afterLaugh(wanted, end, sentences.slice(s.endLine)) : end + BREATH, next, laughs ? Infinity : nextSentence));
      if (bounded > end + EPS) {
        if (wanted > end + EPS) snapped++;
        end = bounded;
      }
    }
    const start = starts[i];
    const seconds = end - start;
    const attrs = { kind: s.kind, closerLine: s.closer, startLine: s.startLine, endLine: s.endLine, standsAlone: s.standsAlone };
    if (s.performer !== null) attrs.performer = s.performer;
    if (s.callbackTo !== null) attrs.callbackTo = `${prefix}-${s.callbackTo + 1}`;
    if (minSeconds > 0 && seconds < minSeconds) attrs.tooShort = true;
    if (maxSeconds > 0 && seconds > maxSeconds) attrs.tooLong = true;
    // The title is what a cut made of it is named: with kindInTitle it says the kind, and past flagSeconds it says so.
    const long = flagSeconds > 0 && seconds > flagSeconds;
    if (long) attrs.long = true;
    const title = [kindInTitle ? s.kind : null, s.title, long ? `over ${flagSeconds} s` : null].filter(Boolean).join(" · ");
    segments.push({ id: `${prefix}-${i + 1}`, label, start: r3(start), end: r3(end), title, ...(s.tags.length > 0 ? { tags: s.tags } : {}), attrs });
  });
  return { segments, snapped };
}
