# Footage is made from cases, so it can be deleted

Every shot's recipe and values are saved as a **case** in the store: a shot of an experiment is a case of it, a shot filmed alone a case of `<recipe>-shots`, and a shot a composition plays a case of `<composition>-<recipe>`. Values are kept whole and read as JSON (the producer module reads its older text forms), so a change of a recipe's defaults can't change what a case films. A composition notes the case each of its shots came from. When a shot's clip or still is gone, HomeStudio puts it back from its case's newest film, or films the case and puts it in when it lands.

So footage is a cache, and the cases are the record: deleting every clip loses nothing a recipe can't make again. We chose this over keeping footage as the truth because the owner wants clean footage generated on demand ("since everything is recipe based i want to prove it we can generate more clean footage deterministically", 2026-10-05). The cost is that a case films the same twice only if its recipe is deterministic, which a game has yet to prove (the proof reports which recipes match). A composition still keeps the exact shot it picked while that shot exists; a newer shot of the same case is offered, never swapped in.

Decided on Every shot's recipe and values saved as cases, 2026-10-05.
