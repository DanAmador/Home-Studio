# A mark pinned to an action or a beat belongs to its case

A mark pinned to an event (a schedule action or a beat) is stored with the **case** the shot was filmed from, not under one shot, so every new shot of that case keeps it; a mark pinned to a frame or a range stays with its shot. We chose this because footage is made from cases ([ADR 0002](0002-footage-is-made-from-cases.md)): shots are refilmed and deleted, and in the tool before this one marks lived with the performance and survived every new take, which the owner wants kept. Pinning to events rather than frames is what lets a mark land right in a refilm whose timing moved. Until now marks lived per shot (`producers/<p>/marks/<shot>.json`) and an event pin only followed its event into a newer shot as an offer.

Decided on A video's brief and tutorial metadata, 2026-10-07, taken under the owner's standing rule that recommendations he doesn't reject stand.
