// The command of the people.bytetrack prep module: reads a PrepRequest on stdin, tracks the detections it was handed,
// writes the regions body (FilmData) to outputs.regions and answers on stdout in the prep contract's JSON lines.
import { readFile, writeFile } from "node:fs/promises";
import { parseDetections, trackPeople, type TrackParams } from "./bytetrack.ts";

const say = (line: object) => console.log(JSON.stringify(line));

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const request = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    inputs?: Record<string, { file: string } | null>;
    params?: Partial<TrackParams>;
    outputs?: Record<string, string>;
  };
  const input = request.inputs?.detections?.file;
  const output = request.outputs?.regions;
  if (!input || !output) {
    say({ failed: { message: "The request has no detections input and regions output." } });
    process.exit(1);
  }
  const { header, samples } = parseDetections(await readFile(input, "utf8"));
  say({ progress: { phase: "tracking", detail: `${samples.length} samples` } });
  const tracked = trackPeople(header, samples, request.params ?? {});
  await writeFile(output, JSON.stringify(tracked.film));
  const crowd = tracked.people.map((p) => `${p.id} ${p.seconds} s`).join(", ");
  say({ done: { labels: { regions: tracked.people.map((p) => p.id) }, notes: [tracked.people.length === 0 ? "Nobody on stage." : `${tracked.people.length} on stage: ${crowd}.`] } });
}

main().catch((error: unknown) => {
  say({ failed: { message: error instanceof Error ? error.message : String(error) } });
  process.exit(1);
});
