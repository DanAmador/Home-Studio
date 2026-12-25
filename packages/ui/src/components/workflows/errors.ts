/**
 * A run item's error in plain words (inspects-runs 450): the engine's words are for agents and keep their ids, tools and codes, so a
 * person reads a sentence first and opens the full text behind it. The engine's texts stay as they are; this only reads them.
 */
export interface PlainError {
  /** What happened, in a sentence a person who isn't the owner reads. */
  says: string;
  /** What to do about it, when there is something to do. */
  next?: string;
  /** Whether running the step again may help (a failure, not a skip or a cancel). */
  again: boolean;
}

const AUTH = /log ?in|logged out|auth|expired|credential|401/i;

/** The words an engine tool's refusal carries: `<tool> answered <status>: <message>`, the message's own text when it is JSON. */
function refusal(text: string): { tool: string; status: number; message: string } | null {
  const m = /^([a-z_]+) answered (\d{3}):\s*([\s\S]*)$/.exec(text);
  if (!m) return null;
  let message = m[3]!.trim();
  try {
    const body = JSON.parse(message) as { message?: unknown };
    if (typeof body.message === "string") message = body.message;
  } catch {
    /* plain text already */
  }
  return { tool: m[1]!, status: Number(m[2]), message };
}

/** The step part of an item id (`finish/render@bit:bits-4` → `finish/render`), for a sentence about the item above. */
const stepOf = (id: string) => id.split("@")[0]!.split("/").pop()!;

const firstSentence = (text: string) => {
  const m = /^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim());
  return (m ? m[0] : text.trim()).slice(0, 240);
};

export function plainError(error: string): PlainError {
  const text = error.trim();
  let m: RegExpExecArray | null;

  // Skipped, not failed: something above it didn't give it what it reads.
  if ((m = /^(\S+@\S+) (failed|skipped|cancelled)\.$/.exec(text))) {
    const above = stepOf(m[1]!);
    return m[2] === "failed"
      ? { says: `Not run: the step before it (${above}) failed for this item.`, next: `Fix ${above} first; running it again runs this one too.`, again: false }
      : { says: `Not run: the step before it (${above}) was skipped for this item.`, again: false };
  }
  if ((m = /^\S+@\S+ made no "([^"]+)"\.$/.exec(text))) return { says: `Not run: the step before it made no ${m[1]} for it.`, again: false };
  if (/^Every feeder of "[^"]+" failed or made nothing\.$/.test(text)) return { says: "Not run: every item before it failed or made nothing, so nothing reached it.", again: false };
  if ((m = /^The run has no input "([^"]+)"\.$/.exec(text))) return { says: `Not run: the run wasn't given a ${m[1]}.`, next: "Start a new run and pick one.", again: false };
  if (text === "The run was cancelled.") return { says: "Stopped: the run was cancelled.", again: false };
  if (/^rejected by the owner/.test(text)) return { says: text.includes("was deleted") ? "Not run: what it waited on was deleted." : "You rejected it at review, so nothing below it ran.", again: false };

  // Claude.
  if ((m = /^Claude's (turn|check of the units) failed: ([\s\S]*)$/.exec(text)))
    return AUTH.test(m[2]!)
      ? { says: "Claude couldn't answer: its login has run out.", next: "Sign in to Claude again on this computer, then run the step again.", again: true }
      : { says: `Claude couldn't answer: ${firstSentence(m[2]!)}`, next: "Run the step again; if it fails the same way, look at the full error.", again: true };
  if (/^Claude's (answer|check) (isn't|is not|doesn't)/.test(text)) return { says: "Claude answered in a shape this step can't use.", next: "Run it again. If it keeps happening, the step's prompt needs a change.", again: true };
  if (/no agent is configured/.test(text)) return { says: "This step asks Claude, and no Claude is set up for this engine.", next: "Set up Claude in the engine's settings, or clear the step's prompt.", again: true };
  if (/^Every (segment|unit) (Claude picked )?was dropped/.test(text)) return { says: "Claude left out every part it was offered, so nothing was picked.", next: "Read Claude's answer below for why; another recording or prompt may do better.", again: true };
  if (/^No segment is .* nothing to pick from\.?$/.test(text)) return { says: "No part of the recording is the right length and scored well enough, so there was nothing to pick.", next: "Change the lengths in the step's settings, or try a longer recording.", again: false };

  // Export / render failures most likely on a stranger's computer (W5).
  if ((m = /^The video renderer can't use (.+?): (it is on another drive|it may not read)/.exec(text)))
    return {
      says: m[2] === "it may not read" ? `The video renderer may not read the folder ${m[1]!.split("/").pop()} is kept in.` : `${m[1]!.split("/").pop()} is on another drive, and this video was brought in from elsewhere, so the export can't use it.`,
      next: "Move the file into HomeStudio's library, then try again.",
      again: true,
    };
  if (/^(?:Cancelled\.?|The render was cancelled\.?|Export cancelled\.?)$/i.test(text) || /aborted by (?:the )?(?:user|person)/i.test(text))
    return { says: "You stopped this export.", next: "Start it again whenever you're ready.", again: true };
  if (/\bENOSPC\b|\bEDQUOT\b|no space left on device|disk is full|not enough free space|disk quota/i.test(text))
    return { says: "Your disk is full, so the export couldn't be saved.", next: "Free some space and try again.", again: true };
  if (/Could not find Chrome|no usable browser|browser executable.*not found|executable doesn't exist|Cannot find Chrome|ENOENT.*chrom/i.test(text))
    return { says: "Chrome wasn't found on this computer.", next: "Install Google Chrome, then try again.", again: true };
  if (/Chrome cannot start|Failed to launch the browser process|crashed at launch|(?:Chrome|browser).{0,60}timed? ?out|timed? ?out.{0,80}(?:connect to the browser|WS endpoint|launch.{0,30}browser|Chrome)/i.test(text))
    return { says: "Chrome couldn't start in time — the computer may be busy.", next: "Close a few apps and try again.", again: true };
  if (/\bENOMEM\b|out of memory|heap limit|cannot allocate memory|killed with signal SIGKILL|\bSIGKILL\b|ended with 137|exit code 137/i.test(text))
    return { says: "The computer ran out of memory during the export.", next: "Close other apps or try a lower quality, then try again.", again: true };
  if (/Can't render "[^"]+": (?:\d+ recordings|a recording) it plays (?:isn't|aren't) there/i.test(text) || (/(?:\bENOENT\b|no such file or directory)/i.test(text) && /\.(?:mp4|mov|mkv|webm|m4v|avi|wav|m4a|mp3|aac)\b/i.test(text)))
    return { says: "A video used in this edit is missing.", next: "Plug in the drive or put the file back, then try again.", again: true };

  // The engine and its jobs. The renderer's own words come first: they are long and name files.
  if ((m = /-\s+(\S+?):\s+the file does not exist/.exec(text))) return { says: `The render couldn't find a file the video uses: ${m[1]!.split("/").pop()}.`, next: "Put the file back, or open the composition and fix what uses it, then run the step again.", again: true };
  if (/hyperframes render ended with \d+/.test(text)) return { says: "The video renderer stopped with an error.", next: "Read the full error for the part it names, fix it, then run the step again.", again: true };
  if (/^The engine stopped (while|during)/.test(text)) return { says: "The engine stopped while this step was working, so it may be half done.", next: "Look at what it made, then run it again.", again: true };
  if ((m = /^The (\w+) job \S+ is gone/.exec(text))) return { says: "Its job was lost, likely when the engine restarted.", next: "Run it again.", again: true };
  if ((m = /^Job \S+ (failed|refused|cancelled)(?::\s*([\s\S]*))?\.?$/.exec(text)))
    return m[1] === "cancelled"
      ? { says: "Its job was cancelled before it finished.", next: "Run it again.", again: true }
      : { says: m[2] ? `Its job ${m[1] === "refused" ? "was refused" : "failed"}: ${firstSentence(m[2])}` : `Its job ${m[1] === "refused" ? "was refused" : "failed"} without saying why.`, next: "Read the full error, fix what it names, then run it again.", again: true };
  if (/^producer (held|offline)/.test(text)) return { says: "Waiting: the app that films it is on hold or not open.", next: "Open it, then continue the run.", again: false };
  if (/The library has no file for|isn't in the library/.test(text)) return { says: "Its recording isn't in the library any more.", next: "Put the recording back, then run it again.", again: true };
  if (/abort|timed? ?out/i.test(text)) return { says: "It took too long and was stopped.", next: "Run it again.", again: true };

  // A tool the step called refused.
  const r = refusal(text);
  if (r) {
    if ((m = /no query "@?([^"]+)"/.exec(r.message))) return { says: `The recording has no "${m[1]}" yet, which this step reads.`, next: "Prep the recording with a recipe that makes it, then run the step again.", again: true };
    if (r.status === 404) return { says: `Something it needs isn't there: ${firstSentence(r.message)}`, again: true };
    if (r.status === 409) return { says: `It can't be done now: ${firstSentence(r.message)}`, again: true };
    if (r.status === 503) return { says: "The engine or the app it needs was busy or not open.", next: "Run it again in a moment.", again: true };
    if (r.status >= 500) return { says: "The engine hit a bug doing this step.", next: "Run it again; if it fails the same way, send the full error to whoever looks after HomeStudio.", again: true };
    return { says: `It was refused: ${firstSentence(r.message)}`, next: "Read the full error, fix what it names, then run it again.", again: true };
  }

  return { says: firstSentence(text), again: true };
}

/** One plain line: what happened and what to do. */
export function plainLine(error: string): string {
  const { says, next } = plainError(error);
  return next ? `${says} ${next}` : says;
}
