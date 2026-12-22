// A probe of the Scenes row's drop of a block of HyperFrames' registry (HomeStudio#137): what the browser tool's
// own drag cannot do, which is let go over the row. Paste it into the page's console, or run it as the browser
// tool's javascript, on a THROWAWAY composition open in the studio with the Media rail on HyperFrames and
// the block's row on screen (search its name). It installs the block, so it refuses any composition whose
// name does not start with `zz-`.
//
// What it does is what Chrome does for a person, minus the pointer: it builds one real DataTransfer, lets the
// block's row fill it by its own dragstart handler, then dispatches dragenter, dragover and drop as real
// DragEvents at the x of SECOND on the Scenes row, and reads what the engine recorded. What it proves is the
// wiring that lib/hyperframes.test.ts cannot: row -> dataTransfer -> ScenesDrop's handlers -> axis -> droppedSecond
// -> the install route -> the engine's own record ("added block <name> at <n> s"). The x it drops at comes from
// where the scene clips are drawn, not from the code under test, so the answer is checked against the picture.
//
// What it cannot prove is Chrome's own drag session: that a held pointer produces a dragover at the release point
// and a drop from it. Only a pointer that moves in steps and then lets go can, and the browser tool delivers one move.
//
// To use: set BLOCK and SECOND, paste, read the JSON it answers with: `ok: true` means the engine recorded the
// block at SECOND within a frame of the pixel's rounding; `said` is the row's own words while the block was held.
(async () => {
  const BLOCK = "plasma";
  const SECOND = 20;
  const TOLERANCE = 0.15; // the 4 px gap drawn between clips, in seconds, at the widest zoom this is meant for

  const name = decodeURIComponent(location.hash.split("/").filter(Boolean).pop() ?? "").split("?")[0];
  if (!name.startsWith("zz-")) return { ok: false, refused: `"${name}" is not a throwaway: this installs a block, so only a composition named zz-… is touched` };
  const api = async () => (await fetch(`/api/compositions/${encodeURIComponent(name)}`)).json();

  const plus = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? "").startsWith(`Put the block ${BLOCK} on the cut`));
  const row = plus?.closest("[draggable=true]");
  if (!row) return { ok: false, refused: `no draggable row for the block ${BLOCK}: open Media > HyperFrames and search for it` };

  const before = await api();
  const scene = before.shotsInOrder.find((s) => SECOND >= s.start && SECOND <= s.start + s.seconds);
  if (!scene) return { ok: false, refused: `${SECOND} s is outside the composition's ${before.seconds} s` };
  // The widest element carrying the scene's slot is its clip; the drop lands where the clip is drawn for that second.
  const clip = [...document.querySelectorAll("span")].filter((e) => e.textContent.trim() === scene.slot && e.getBoundingClientRect().top > 250).sort((a, b) => b.getBoundingClientRect().width - a.getBoundingClientRect().width)[0]?.getBoundingClientRect();
  if (!clip) return { ok: false, refused: `the clip of ${scene.slot} is not on screen` };
  const x = clip.left + ((SECOND - scene.start) / scene.seconds) * clip.width;
  const y = clip.top + clip.height / 2;
  const target = document.elementFromPoint(x, y);

  const dt = new DataTransfer();
  const fire = (el, type, at) => {
    const event = new DragEvent(type, { bubbles: true, cancelable: true, clientX: at ?? x, clientY: y, dataTransfer: dt });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  };
  fire(row, "dragstart", row.getBoundingClientRect().left + 10);
  const carried = [...dt.types];
  fire(target, "dragenter");
  const accepted = fire(target, "dragover");
  await new Promise((r) => setTimeout(r, 150));
  const said = [...document.querySelectorAll("[role=status]")].map((e) => e.textContent).find((t) => /Let go/.test(t)) ?? null;
  const dropped = fire(target, "drop");

  // The install runs the CLI, so the answer takes seconds.
  let after = before;
  for (let i = 0; i < 60 && after.shotsInOrder.length === before.shotsInOrder.length; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    after = await api();
  }
  const recorded = after.history?.undo ?? null;
  const at = Number(/ at ([\d.]+) s$/.exec(recorded ?? "")?.[1]);
  return {
    ok: dropped && Math.abs(at - SECOND) <= TOLERANCE,
    carried,
    dragoverAccepted: accepted,
    dropHandled: dropped,
    said,
    recorded,
    asked: SECOND,
    scenes: after.shotsInOrder.map((s) => `${s.slot} ${s.start}+${s.seconds}`),
  };
})();
