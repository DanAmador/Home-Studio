import { useState, type ReactNode } from "react";
import { Button, Card, Cards, Field, Notice, Page, Progress, Row, Rows, Status, Switch, Tabs } from "@/components/parts";

/** A stage in a spotlight, drawn here so the page needs no recording. */
const STAGE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><radialGradient id="g" cx=".5" cy=".35" r=".6"><stop offset="0" stop-color="#b4643c"/><stop offset=".55" stop-color="#4a2030"/><stop offset="1" stop-color="#150d12"/></radialGradient></defs><rect width="320" height="180" fill="url(#g)"/><path d="M0 152h320v28H0z" fill="#0d090b"/><path d="M161 74v82m-13 0h26" stroke="#ddd" stroke-width="2.5"/><rect x="156" y="58" width="10" height="18" rx="5" fill="#ddd"/></svg>`,
)}`;

const CLIPS = [
  { title: "Spending Christmas alone", time: "0:34", kept: true },
  { title: "A friend who farts too much", time: "0:42", kept: false },
  { title: "Boyfriend hasn't proposed after a year, and the whole front row has an opinion", time: "2:10", kept: true },
];

/** One part: its name, it live, and when to use it. */
function Example({ name, use, children }: { name: string; use: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="min-w-0">
      <h2 className="mb-2 type-lead font-semibold">{name}</h2>
      <div className="flex min-h-16 flex-wrap items-center gap-2.5">{children}</div>
      <p className="mt-2.5 text-muted-foreground">{use}</p>
    </section>
  );
}

/** `#/:parts`: the ten shared parts, each one live. The page itself is the first of them. */
export function PartsView() {
  const [tab, setTab] = useState("clips");
  const [filter, setFilter] = useState("all");
  const [picked, setPicked] = useState(CLIPS[0]!.title);
  const [name, setName] = useState("Ana, Ben");
  const [failed, setFailed] = useState(true);
  const kept = CLIPS.filter((c) => c.kept);
  const shown = filter === "all" ? CLIPS : CLIPS.filter((c) => c.kept === (filter === "kept"));

  return (
    <Page title="Shared parts">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,300px),1fr))] gap-x-8 gap-y-10">
        <Example name="Page" use="Title, one main button, one margin. Every page starts here, this one too.">
          <div className="w-full overflow-hidden rounded-lg border">
            {/* Drawn, not a second Page: a page has one title. */}
            <div aria-hidden className="flex items-center justify-between gap-3 p-6">
              <span className="type-heading font-semibold tracking-tight">Friday Night</span>
              <span className="flex h-8 items-center rounded-md bg-primary px-3.5 font-semibold text-primary-foreground">Find clips</span>
            </div>
          </div>
        </Example>

        <Example name="Tabs" use="Move between places. Left and Right work too.">
          <Tabs aria-label="Example places" value={tab} onChange={setTab} items={[{ id: "clips", label: "Clips", count: 12 }, { id: "exports", label: "Exports" }]}>
            {tab === "clips" ? "The clips are here." : "The exports are here."}
          </Tabs>
        </Example>

        <Example name="Switch" use="Filter what is on the page. This one filters the rows of Row.">
          <Switch
            aria-label="Example filter"
            value={filter}
            onChange={setFilter}
            items={[{ id: "all", label: "All", count: CLIPS.length }, { id: "kept", label: "Kept", count: kept.length }, { id: "rejected", label: "Rejected", count: CLIPS.length - kept.length }]}
          />
        </Example>

        <Example name="Button" use="One yellow per screen, 32 px high. The rest are plain, or bare beside them.">
          <Button look="main">Export</Button>
          <Button>Rename</Button>
          <Button look="bare">Cancel</Button>
        </Example>

        <Example name="Status" use="Said once, always the same four colours. Grey is for what needs nothing.">
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <Status is="needs-you" />
            <Status is="ready" />
            <Status is="exported" />
            <Status is="failed" />
            <Status is="quiet">Edited today</Status>
          </div>
        </Example>

        <Example name="Row" use="Clips, runs, exports and files. Up and Down move, Enter opens.">
          <div className="w-full">
            <Rows aria-label="Example clips">
              {shown.map((c) => (
                <Row key={c.title} title={c.title} time={c.time} selected={c.title === picked} onSelect={() => setPicked(c.title)} status={c.kept ? <Status is="ready">Kept</Status> : <Status is="quiet">Rejected</Status>} />
              ))}
            </Rows>
          </div>
        </Example>

        <Example name="Card" use="Projects, recordings and compositions. The whole card opens it.">
          <div className="w-full">
            <Cards aria-label="Example recordings">
              <Card title="set-2.mp4" picture={STAGE} time="0:42" href="#/:parts">
                <Status is="ready" />
              </Card>
            </Cards>
          </div>
        </Example>

        <Example name="Field" use="The label stays while you type. A hint or an error goes under it.">
          <Field label="Who is on stage" value={name} onChange={(e) => setName(e.target.value)} hint="Names, with a comma between them" error={name.trim() ? undefined : "Say who is on stage"} />
        </Example>

        <Example name="Progress" use="Preparing, downloading and exporting. The second doesn't know how far it is.">
          <Progress label="Listening to set-2.mp4" value={62} />
          <Progress label="Finding who is talking" value={null} />
        </Example>

        <Example name="Notice" use="Empty pages and errors, always with a way on.">
          {failed ? (
            <Notice title="Exports couldn't load." action={<Button onClick={() => setFailed(false)}>Try again</Button>} />
          ) : (
            <Notice title="No exports yet." action={<Button onClick={() => setFailed(true)}>Show the error</Button>}>
              Export a clip and it lands here.
            </Notice>
          )}
        </Example>
      </div>
    </Page>
  );
}
