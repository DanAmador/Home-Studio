import { describe, expect, it } from "vitest";
import { plainError, plainLine } from "./errors";

describe("plainError", () => {
  it("says a skip is not a failure, and names the step above", () => {
    expect(plainError("pick@recording:sets/a.mp4 failed.")).toEqual({ says: "Not run: the step before it (pick) failed for this item.", next: "Fix pick first; running it again runs this one too.", again: false });
    expect(plainError("finish/review@bit:bits-4 skipped.").says).toBe("Not run: the step before it (review) was skipped for this item.");
    expect(plainError('Every feeder of "units" failed or made nothing.').again).toBe(false);
    expect(plainError("The run was cancelled.").says).toBe("Stopped: the run was cancelled.");
    expect(plainError("rejected by the owner").says).toBe("You rejected it at review, so nothing below it ran.");
  });

  it("reads a tool's refusal by what it says", () => {
    expect(plainError('track_query answered 400: no query "@bits-scored"')).toMatchObject({ says: 'The recording has no "bits-scored" yet, which this step reads.', again: true });
    expect(plainError('add_recording 500: x').says).toBe("add_recording 500: x");
    expect(plainError('render answered 500: {"statusCode":500,"error":"Internal Server Error","message":"boom"}').says).toBe("The engine hit a bug doing this step.");
    expect(plainError('cut_words answered 409: {"error":"conflict","message":"The cut is gone. Look again."}').says).toBe("It can't be done now: The cut is gone.");
  });

  it("names a failed job's reason and a lost one", () => {
    expect(plainError("Job render-12 failed: HyperFrames exited with 1. See the log.").says).toBe("Its job failed: HyperFrames exited with 1.");
    expect(plainError("Job render-12 failed.").says).toBe("Its job failed without saying why.");
    expect(plainError("The renderer job r-3 is gone: no lane or the queue's history has it.").says).toBe("Its job was lost, likely when the engine restarted.");
  });

  it("reads the renderer's long output as one sentence", () => {
    const missing = "Job 4179af8a failed: hyperframes render ended with 1: \n   1 composition file referenced by data-composition-src cannot be rendered:\n     - compositions/set-003.html: the file does not exist\n   \n   Check that each file referenced by data-composition-src contains valid HTML.";
    expect(plainError(missing)).toMatchObject({ says: "The render couldn't find a file the video uses: set-003.html.", again: true });
    expect(plainError("Job r1 failed: hyperframes render ended with 2: Error: Chrome crashed.").says).toBe("The video renderer stopped with an error.");
  });

  it("tells Claude's failures apart: a login, a shape, none set up", () => {
    expect(plainError("Claude's turn failed: The session failed: login expired")).toMatchObject({ says: "Claude couldn't answer: its login has run out.", again: true });
    expect(plainError("Claude's answer isn't a list of picks. Claude said: hi").says).toBe("Claude answered in a shape this step can't use.");
    expect(plainError("The node has a prompt and no agent is configured to answer it: set `agent` in the config.").says).toBe("This step asks Claude, and no Claude is set up for this engine.");
  });

  it("falls back to the error's first sentence", () => {
    expect(plainError("Something odd happened. More words here.")).toEqual({ says: "Something odd happened.", again: true });
  });

  it("names the footage an export could not use from another drive", () => {
    expect(plainError("The video renderer can't use refs/library/Drive/take 1.mp4: it is on another drive, and this video was brought in from elsewhere. Move it into HomeStudio's library, then export again.")).toEqual({
      says: "take 1.mp4 is on another drive, and this video was brought in from elsewhere, so the export can't use it.",
      next: "Move the file into HomeStudio's library, then try again.",
      again: true,
    });
    expect(plainError("The video renderer can't use refs/library/Drive/take 1.mp4: it may not read the folder the file is kept in. Move it into HomeStudio's library, then export again.")?.says).toBe("The video renderer may not read the folder take 1.mp4 is kept in.");
  });

  it("turns each of the six common export failures into one plain line (W5)", () => {
    const cases: [string, string, string][] = [
      [
        "Chrome timed out",
        "hyperframes render ended with 1: Error: Chrome cannot start. Set HYPERFRAMES_BROWSER_PATH to a Chrome or Chromium executable.",
        "Chrome couldn't start in time — the computer may be busy. Close a few apps and try again.",
      ],
      [
        "disk full",
        "hyperframes render ended with 1: Error: ENOSPC: no space left on device, write",
        "Your disk is full, so the export couldn't be saved. Free some space and try again.",
      ],
      [
        "no Chrome found",
        "hyperframes render ended with 1: Error: Could not find Chrome (ver. 131.0.6778.204).",
        "Chrome wasn't found on this computer. Install Google Chrome, then try again.",
      ],
      [
        "missing video",
        'Can\'t render "teaser": a recording it plays isn\'t there (set-1.mp4). Plug the drive in or bring them back, then render again.',
        "A video used in this edit is missing. Plug in the drive or put the file back, then try again.",
      ],
      [
        "memory",
        "hyperframes render ended with 137: FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory",
        "The computer ran out of memory during the export. Close other apps or try a lower quality, then try again.",
      ],
      [
        "stopped by the person",
        "Cancelled.",
        "You stopped this export. Start it again whenever you're ready.",
      ],
    ];
    for (const [, raw, expected] of cases) {
      expect(plainLine(raw)).toBe(expected);
      expect(plainError(raw).again).toBe(true);
    }
  });
});
