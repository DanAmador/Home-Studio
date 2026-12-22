import type { CompositionDelivery, Connections, SentVideo } from "@homestudio/contract/api";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { CATEGORIES, DESTINATIONS, EMPTY_DELIVERY, auditWord, categoryOptions, connectedCount, alreadySentTo, connectionsShown, destinationWord, disconnectedWord, formatRows, overwriteWarning, privacyWord, safeLink, sendFailedWord, sendFormats, sendSays, sentTo, whenWord, writeFailedWord, writeWarning, writtenFormats, SEND_LOST_WORD } from "./deliveries";

describe("destinationWord", () => {
  it("names both variables the engine is missing", () => {
    const word = destinationWord("no-credentials");
    expect(word).toContain("HOMESTUDIO_YOUTUBE_CLIENT_ID");
    expect(word).toContain("HOMESTUDIO_YOUTUBE_CLIENT_SECRET");
  });

  it("says a destination with an OAuth client but no account is not connected", () => {
    expect(destinationWord("disconnected")).toBe("Not connected");
  });

  it("says whose address a connection is", () => {
    expect(destinationWord("connected", "dan@example.com")).toBe("Connected as dan@example.com");
  });

  it("does not invent an account when the engine named none", () => {
    expect(destinationWord("connected")).toBe("Connected");
  });

  it("ignores an account on a state that has none", () => {
    expect(destinationWord("disconnected", "dan@example.com")).toBe("Not connected");
  });
});

describe("auditWord", () => {
  it("warns that unaudited uploads land private", () => {
    expect(auditWord(false)).toMatch(/private/);
  });

  it("does not promise public uploads once audited", () => {
    expect(auditWord(true)).not.toMatch(/public/);
  });
});

describe("connectedCount", () => {
  const of = (state: NonNullable<Connections["youtube"]>["state"]): Connections => ({ youtube: { state } });

  it("counts a connected account", () => {
    expect(connectedCount(of("connected"))).toBe(1);
  });

  it("counts neither a missing client nor a missing account", () => {
    expect(connectedCount(of("no-credentials"))).toBe(0);
    expect(connectedCount(of("disconnected"))).toBe(0);
  });
});

describe("disconnectedWord", () => {
  it("is plain when Google withdrew the grant", () => {
    expect(disconnectedWord(true)).toBe("Disconnected.");
  });

  it("says what is left to do when Google could not be asked", () => {
    expect(disconnectedWord(false)).toMatch(/Google account/);
  });
});

describe("connectionsShown", () => {
  const held: Connections = { youtube: { state: "disconnected" } };

  it("shows the answer the engine gave", () => {
    expect(connectionsShown({ data: held, isError: false })).toBe(held);
  });

  it("shows nothing while there is no answer yet", () => {
    expect(connectionsShown({ isError: false })).toBeUndefined();
  });

  it("does not show the answer held from before a refetch that failed", () => {
    expect(connectionsShown({ data: held, isError: true })).toBeUndefined();
  });
});

describe("DESTINATIONS", () => {
  it("keeps the approval TikTok waits for and leaves none on YouTube", () => {
    const approval = Object.fromEntries(DESTINATIONS.map((d) => [d.id, d.approval]));
    expect(approval).toEqual({ youtube: false, tiktok: true });
  });
});

const said = (patch: Partial<CompositionDelivery>): CompositionDelivery => ({ ...EMPTY_DELIVERY, ...patch });

describe("formatRows", () => {
  it("is a row per format named and none where none is", () => {
    expect(formatRows(EMPTY_DELIVERY, [])).toEqual([]);
    expect(formatRows(EMPTY_DELIVERY, ["9x16", "16x9"]).map((r) => r.format)).toEqual(["9x16", "16x9"]);
  });

  it("marks a format overridden where it says anything of its own", () => {
    const d = said({ formats: { "9x16": { title: "", description: "", tags: ["short"] }, "16x9": { title: "", description: "", tags: [] } } });
    expect(formatRows(d, ["9x16", "16x9", "1x1"])).toEqual([
      { format: "9x16", overridden: true },
      { format: "16x9", overridden: false },
      { format: "1x1", overridden: false },
    ]);
  });

  it("does not count blank space as saying something", () => {
    const d = said({ formats: { "9x16": { title: "  ", description: "\n", tags: [] } } });
    expect(formatRows(d, ["9x16"])[0]!.overridden).toBe(false);
  });

  it("leaves out an override of a format not named", () => {
    const d = said({ formats: { "4x5": { title: "Old", description: "", tags: [] } } });
    expect(formatRows(d, ["9x16"]).map((r) => r.format)).toEqual(["9x16"]);
  });

  it("shows every set a write leaves behind, so the warning never names words that are not on screen", () => {
    const d = said({ formats: { "9x16": { title: "Mine", description: "", tags: [] } } });
    const written = writtenFormats({}, ["16x9", "9x16"]);
    expect(formatRows(d, written).filter((r) => r.overridden).map((r) => r.format)).toEqual(["9x16"]);
    expect(overwriteWarning(d, written)).toContain("9:16");
  });
});

describe("categoryOptions", () => {
  it("puts Science & Technology and Gaming first, then the rest by id", () => {
    const ids = categoryOptions("28").map((c) => c.id);
    expect(ids.slice(0, 2)).toEqual(["28", "20"]);
    expect(ids).toHaveLength(CATEGORIES.length);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps a category the list does not know, so the select never shows another one than is saved", () => {
    const options = categoryOptions("44");
    expect(options.some((c) => c.id === "44")).toBe(true);
    expect(options[0]!.id).toBe("28");
  });
});

describe("writtenFormats", () => {
  it("is the formats that ship, as the engine writes for", () => {
    expect(writtenFormats({ "9x16": "r1" }, ["16x9", "9x16"])).toEqual(["9x16"]);
  });

  it("is every format the composition has while none ships", () => {
    expect(writtenFormats({}, ["16x9", "9x16"])).toEqual(["16x9", "9x16"]);
  });
});

describe("overwriteWarning", () => {
  it("is nothing where nothing has been said, so the button just runs", () => {
    expect(overwriteWarning(EMPTY_DELIVERY, ["16x9"])).toBeNull();
    expect(overwriteWarning(said({ title: "   " }), [])).toBeNull();
  });

  it("names exactly what the owner has written and says there is no undo", () => {
    const w = overwriteWarning(said({ title: "Mine", tags: ["a"] }), ["16x9"])!;
    expect(w).toContain("title");
    expect(w).toContain("tags");
    expect(w).not.toContain("description");
    expect(w).toMatch(/no undo/i);
  });

  it("counts a format's own words only where the write reaches that format", () => {
    const d = said({ formats: { "9x16": { title: "", description: "Hand written", tags: [] } } });
    expect(overwriteWarning(d, ["9x16"])).toContain("9:16");
    expect(overwriteWarning(d, ["16x9"])).toBeNull();
  });

  it("does not warn about a number of fields it did not find", () => {
    const d = said({ description: "x", formats: { "9x16": { title: "t", description: "", tags: [] }, "16x9": { title: "", description: "", tags: [] } } });
    const w = overwriteWarning(d, ["9x16", "16x9"])!;
    expect(w).toContain("description");
    expect(w).toContain("9:16");
    expect(w).not.toContain("16:9");
  });
});

describe("writeFailedWord", () => {
  it("says nothing was changed after the engine's reason", () => {
    expect(writeFailedWord("The answer didn't fit: /title is too long.")).toBe("The answer didn't fit: /title is too long. Nothing was changed.");
  });

  it("does not double the full stop", () => {
    expect(writeFailedWord("Stopped.")).toBe("Stopped. Nothing was changed.");
    expect(writeFailedWord("No agent")).toBe("No agent. Nothing was changed.");
  });
});

describe("writeWarning", () => {
  it("lets the write run where nothing is written and nothing is being saved", () => {
    expect(writeWarning(EMPTY_DELIVERY, ["16x9"], false)).toBeNull();
  });

  it("holds the write for a yes while a save is out, though the form still reads the field as empty", () => {
    const w = writeWarning(EMPTY_DELIVERY, ["16x9"], true);
    expect(w).toMatch(/still being saved/);
    expect(w).toMatch(/no undo/i);
  });

  it("names what is written, and not a guess, where it is known", () => {
    const w = writeWarning(said({ title: "Mine" }), [], true)!;
    expect(w).toContain("title");
    expect(w).not.toMatch(/still being saved/);
  });
});

describe("sendSays", () => {
  const video = (patch: Partial<SentVideo>): SentVideo => ({ destination: "youtube", format: "9x16", render: "r1", videoId: "abcdefghijk", url: "https://www.youtube.com/watch?v=abcdefghijk", at: "2026-10-21T10:00:00.000Z", ...patch });
  const ships = said({ title: "Shared", ships: { "9x16": "r1", "16x9": "r2" } });
  const unaudited = { state: "connected", account: "dan@example.com", audited: false } as const;
  const audited = { ...unaudited, audited: true } as const;

  it("says the videos will land private and can be published on YouTube while the project is unaudited", () => {
    const text = sendSays(ships, sendFormats(ships), unaudited, "Fallback");
    expect(text).toMatch(/private/);
    expect(text).toMatch(/publish/);
    expect(text).not.toMatch(/asking to be public/);
  });

  it("says they are asked to go up public once the owner says the project is audited, and never private", () => {
    const text = sendSays(ships, sendFormats(ships), audited, "Fallback");
    expect(text).toMatch(/public/);
    expect(text).not.toMatch(/private/);
  });

  it("treats an audit answer that is missing as unaudited", () => {
    expect(sendSays(ships, ["9x16"], { state: "connected" }, "Fallback")).toMatch(/private/);
  });

  it("names each format with the take it sends and the title it goes under", () => {
    const text = sendSays(said({ title: "Shared", formats: { "16x9": { title: "Wide", description: "", tags: [] } }, ships: { "9x16": "r1", "16x9": "r2" } }), ["16x9", "9x16"], audited, "Fallback");
    expect(text).toContain('16:9: take r2, as "Wide"');
    expect(text).toContain('9:16: take r1, as "Shared"');
  });

  it("settles the title as the engine does: its own, the shared one, then the composition's", () => {
    expect(sendSays(said({ ships: { "9x16": "r1" } }), ["9x16"], audited, "  Fallback ")).toContain('as "Fallback"');
    expect(sendSays(said({ ships: { "9x16": "r1" } }), ["9x16"], audited, "")).toContain("without a title");
  });

  it("names the account the videos go to", () => {
    expect(sendSays(ships, ["9x16"], unaudited, "T")).toContain("dan@example.com");
  });

  it("says there is nothing to send where no take is picked", () => {
    expect(sendSays(said({}), [], audited, "T")).toMatch(/nothing to send/i);
    expect(sendSays(said({}), ["9x16"], audited, "T")).toMatch(/nothing to send/i);
  });

  it("warns that a take already up will be sent again beside the first copy, with its link", () => {
    const text = sendSays(said({ ships: { "9x16": "r1" }, sent: [video({})] }), ["9x16"], audited, "T");
    expect(text).toContain("already up");
    expect(text).toContain("https://www.youtube.com/watch?v=abcdefghijk");
    expect(text).toMatch(/second copy/);
  });

  it("does not call a different take of the same format already sent", () => {
    expect(sendSays(said({ ships: { "9x16": "r2" }, sent: [video({})] }), ["9x16"], audited, "T")).not.toContain("already up");
  });
});

describe("sendFormats", () => {
  it("is every format with a take picked, in a fixed order", () => {
    expect(sendFormats({ ships: { "9x16": "a", "16x9": "b" } })).toEqual(["16x9", "9x16"]);
    expect(sendFormats({ ships: {} })).toEqual([]);
  });
});

describe("sentTo", () => {
  const v = (patch: Partial<SentVideo>): SentVideo => ({ destination: "youtube", format: "9x16", render: "r1", videoId: "abcdefghijk", url: "https://www.youtube.com/watch?v=abcdefghijk", at: "2026-10-21T10:00:00.000Z", ...patch });

  it("lists the newest first and leaves other destinations out", () => {
    const old = v({ videoId: "old", at: "2026-10-20T10:00:00.000Z" });
    const fresh = v({ videoId: "fresh", at: "2026-10-21T10:00:00.000Z" });
    const elsewhere = v({ videoId: "tiktok", destination: "tiktok", at: "2026-10-22T10:00:00.000Z" });
    expect(sentTo({ sent: [old, elsewhere, fresh] }, "youtube").map((x) => x.videoId)).toEqual(["fresh", "old"]);
  });

  it("puts the entry appended last first where two share a moment, and keeps one with an unreadable stamp", () => {
    const a = v({ videoId: "a" });
    const b = v({ videoId: "b" });
    const odd = v({ videoId: "odd", at: "yesterday" });
    expect(sentTo({ sent: [a, b] }, "youtube").map((x) => x.videoId)).toEqual(["b", "a"]);
    expect(sentTo({ sent: [odd, a] }, "youtube").map((x) => x.videoId)).toEqual(["a", "odd"]);
  });

  it("finds the copy of a take by its format and its render", () => {
    const sent = [v({ render: "r1" })];
    expect(alreadySentTo({ sent }, "9x16", "r1")).toBe(sent[0]);
    expect(alreadySentTo({ sent }, "9x16", "r2")).toBeUndefined();
    expect(alreadySentTo({ sent }, "16x9", "r1")).toBeUndefined();
  });
});

describe("whenWord", () => {
  it("shows a stamp it cannot read as it was written", () => {
    expect(whenWord("yesterday")).toBe("yesterday");
    expect(whenWord("2026-10-21T10:00:00.000Z")).not.toBe("2026-10-21T10:00:00.000Z");
  });
});

describe("privacyWord", () => {
  it("says what YouTube made of the video, in its word", () => {
    expect(privacyWord("private")).toMatch(/private/);
    expect(privacyWord("public")).toMatch(/public/);
    expect(privacyWord("unlisted")).toMatch(/unlisted/);
  });

  it("does not guess when YouTube did not say, or said something new", () => {
    expect(privacyWord(null)).not.toMatch(/public|private/);
    expect(privacyWord(undefined)).not.toMatch(/public|private/);
    expect(privacyWord("scheduled")).toContain("scheduled");
  });

  it("does not call a private video's outcome public", () => {
    expect(privacyWord("private")).not.toMatch(/public/);
  });
});

describe("safeLink", () => {
  it("follows an https address and gives it back normalised", () => {
    expect(safeLink("https://www.youtube.com/watch?v=abcdefghijk")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    expect(safeLink("HTTPS://www.youtube.com/watch?v=abcdefghijk")).toBe("https://www.youtube.com/watch?v=abcdefghijk");
  });

  it.each(["javascript:alert(1)", "  javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<script>alert(1)</script>", "http://www.youtube.com/watch?v=abcdefghijk", "file:///etc/passwd", "vbscript:x", "//www.youtube.com/watch?v=abcdefghijk", "www.youtube.com/watch?v=abcdefghijk", "", "not a url"])(
    "does not follow %j",
    (url) => {
      expect(safeLink(url)).toBeNull();
    },
  );
});

describe("SEND_LOST_WORD", () => {
  it("does not say that nothing was sent", () => {
    expect(SEND_LOST_WORD).toMatch(/not known/);
    expect(SEND_LOST_WORD).toMatch(/before sending again/);
  });
});

describe("sendFailedWord", () => {
  const SENTENCE = "Nothing was uploaded except any video this message names.";
  const refused = (message: string, leftNothingUp: boolean, status = 409) => new ApiError(status, message, "conflict", leftNothingUp);

  it("adds the sentence only to an answer where the engine says it left nothing up", () => {
    expect(sendFailedWord(refused("9x16 can't be sent: its title is too long. Change it in the delivery and send again.", true))).toBe(`9x16 can't be sent: its title is too long. Change it in the delivery and send again. ${SENTENCE}`);
  });

  it("leaves the engine's message alone where it does not say so, such as an upload cut off that may have left a half-made video", () => {
    const cut = "The upload of 9x16 did not finish (fetch failed). It is not resumed; look in YouTube Studio for a half-finished video before sending again.";
    expect(sendFailedWord(refused(cut, false, 502))).toBe(cut);
    expect(sendFailedWord(refused("The id was not recognised; the video may be on the channel.", false, 502))).not.toContain(SENTENCE);
    expect(sendFailedWord(refused('"cut" is already being sent to YouTube. Wait for it to finish.', false))).not.toContain(SENTENCE);
  });

  it("does not take the sentence from the text of the message", () => {
    expect(sendFailedWord(refused(`Something. ${SENTENCE}`, false))).toBe(`Something. ${SENTENCE}`);
    expect(sendFailedWord(refused("Nothing went up.", false))).not.toContain(SENTENCE);
  });

  it("says a lost request is not known, whatever else", () => {
    expect(sendFailedWord(new TypeError("Failed to fetch"))).toBe(SEND_LOST_WORD);
    expect(sendFailedWord(new ApiError(502, "502 Bad Gateway", null, false))).toBe(SEND_LOST_WORD);
  });
});
