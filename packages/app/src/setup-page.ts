import { createServer, type IncomingMessage, type Server } from "node:http";
import { programsOf, type Config } from "@homestudio/engine";
import { AgentChoiceError, chooseAgent, listAgents } from "../../engine/src/agent/choose";
import { saveSetting } from "../../engine/src/config";
import { signInAgent } from "../../engine/src/agent/sign-in";
import { downloadModel, modelDownloads, modelIsHere } from "../../engine/src/compositions/transcript";
import { modelsDir } from "../../engine/src/prep/runner";

/** The first start's Setup page: programs found, the AI agent to use, model downloads, Open HomeStudio. Its script is checked by test/setup-page.test.ts. */
export const SETUP_PAGE = `<!doctype html><html lang=en><meta charset=utf-8><title>HomeStudio Setup</title>
<style>body{font:15px/1.5 system-ui;max-width:720px;margin:40px auto;padding:0 16px;color:#222}li{margin:10px 0}.ok{color:#0a7d33}.no{color:#b3261e}.muted{color:#555}
progress{width:240px;vertical-align:middle}button{font:inherit;padding:4px 12px;cursor:pointer}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}</style>
<main>
<h1>HomeStudio Setup</h1><p id=net aria-live=polite></p><p id=live aria-live=polite aria-atomic=true class=sr-only></p>
<h2>Programs</h2><ul id=programs><li data-empty=1>Checking…</li></ul>
<h2>AI agent</h2><p>Finding clips and asking for changes run on an AI agent installed on this computer. Pick the one to use.</p><ul id=agents><li data-empty=1>Checking…</li></ul><p id=agentnote aria-live=polite></p>
<h2>Downloads</h2><ul id=downloads><li data-empty=1>Checking… (a model already here is verified once, which can take a moment)</li></ul>
<p><label><input id=updates type=checkbox checked> Show a notice when a new version is available</label> <span class=muted>(checks GitHub's latest release; sends nothing about you)</span></p>
<p><button id=go>Open HomeStudio</button> <span id=gonote aria-live=polite></span></p>
</main>
<script>
const size=n=>n>=1e9?(n/1e9).toFixed(1)+" GB":Math.max(1,Math.round(n/1e6))+" MB";
const prog=d=>d.bytes>=1e9?(d.done/1e9).toFixed(2)+" GB of "+(d.bytes/1e9).toFixed(2)+" GB":Math.round(d.done/1e6)+" MB of "+Math.max(1,Math.round(d.bytes/1e6))+" MB";
const mk=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
const announced=new Map();
function announce(id,key,msg){if(announced.get(id)!==key){announced.set(id,key);live.textContent=msg}}
function syncList(ul,items,keyOf,emptyText,update){
  const seen=new Set();
  const byKey=new Map();
  for(const child of Array.from(ul.children))if(child.dataset&&child.dataset.key)byKey.set(child.dataset.key,child);
  if(!items.length){
    if(ul.children.length===1&&ul.children[0].dataset&&ul.children[0].dataset.empty==="1"&&ul.children[0].textContent===emptyText)return;
    const li=mk("li","",emptyText);li.dataset.empty="1";ul.replaceChildren(li);return;
  }
  for(const child of Array.from(ul.children))if(child.dataset&&child.dataset.empty==="1")child.remove();
  for(const item of items){
    const key=keyOf(item);seen.add(key);
    let li=byKey.get(key);
    if(!li){li=document.createElement("li");li.dataset.key=key;ul.appendChild(li)}
    update(li,item);
  }
  for(const [k,li] of byKey)if(!seen.has(k))li.remove();
}
function updateProgram(li,p){
  const sig=p.ok+"|"+p.name+"|"+p.detail;
  if(li.dataset.sig===sig)return;
  li.dataset.sig=sig;
  li.replaceChildren(mk("b",p.ok?"ok":"no",p.ok?"Found":"Missing"),document.createTextNode(" "+p.name+" — "+p.detail));
}
function updateDownload(li,d){
  const state=d.here?"here":d.running?"running":d.error?"error":"idle";
  const headSig=d.name+"|"+d.bytes+"|"+!!d.optional+"|"+d.why;
  if(li.dataset.head!==headSig){
    li.dataset.head=headSig;
    let head=li.querySelector("[data-head]");
    if(!head){head=mk("span");head.dataset.head="1";li.prepend(head)}
    const meta=" ("+size(d.bytes)+(d.optional?", optional":"")+") "+d.why;
    head.replaceChildren(mk("b","",d.name),document.createTextNode(meta),document.createElement("br"));
  }
  let body=li.querySelector("[data-body]");
  if(!body){body=mk("span");body.dataset.body="1";li.appendChild(body)}
  if(state==="running"){
    const pct=d.bytes>0?Math.min(100,Math.floor((d.done/d.bytes)*100)):0;
    const step=pct>=75?"75":pct>=50?"50":pct>=25?"25":"start";
    announce(d.id,"run-"+step,step==="start"?"Downloading "+d.name:d.name+" "+step+" percent downloaded");
    if(li.dataset.state!=="running"){
      li.dataset.state="running";
      const bar=mk("progress");bar.setAttribute("aria-label","Downloading "+d.name);bar.max=d.bytes;bar.value=d.done;
      const txt=mk("span",""," "+prog(d));txt.dataset.prog="1";
      body.replaceChildren(bar,txt);
    }else{
      const bar=body.querySelector("progress");if(bar){bar.max=d.bytes;bar.value=d.done}
      const txt=body.querySelector("[data-prog]");if(txt)txt.textContent=" "+prog(d);
    }
    return;
  }
  if(state==="here"){
    if(announced.has(d.id))announce(d.id,"here",d.name+" downloaded and checked.");
    if(li.dataset.state==="here")return;
    li.dataset.state="here";
    body.replaceChildren(mk("span","ok","Downloaded and checked."));
    return;
  }
  if(state==="error"){
    announce(d.id,"err-"+d.error,d.name+" failed: "+d.error);
    if(li.dataset.state==="error"&&li.dataset.err===d.error)return;
    li.dataset.state="error";li.dataset.err=d.error;
    let btn=body.querySelector("button");
    if(!btn){btn=mk("button","","Retry");btn.dataset.download=d.id}else btn.textContent="Retry";
    let err=body.querySelector("[data-err]");
    if(!err){err=mk("span","no");err.dataset.err="1";body.replaceChildren(err,document.createTextNode(" "),btn)}
    err.textContent="Failed: "+d.error;
    return;
  }
  if(li.dataset.state==="idle")return;
  li.dataset.state="idle";li.dataset.err="";
  const btn=mk("button","","Download");btn.dataset.download=d.id;
  body.replaceChildren(btn);
}
function updateAgent(li,a){
  const needsSignIn=a.signedIn===false&&(a.kind==="claude"||a.kind==="codex");
  const note=needsSignIn?"Not signed in yet.":(a.note||"");
  const sig=[a.name,a.signedIn,a.chosen,needsSignIn,note].join("|");
  if(li.dataset.sig===sig)return;
  li.dataset.sig=sig;
  const parts=[mk("b","",a.name),document.createTextNode(" ")];
  if(a.signedIn)parts.push(mk("span","ok","Signed in"),document.createTextNode(" "));
  if(a.chosen)parts.push(mk("b","ok","In use"));
  else{const b=mk("button","","Use this one");b.dataset.agent=a.id;parts.push(b)}
  if(needsSignIn){
    parts.push(document.createTextNode(" "));
    const s=mk("button","","Sign in");s.dataset.signin=a.id;parts.push(s);
  }
  if(note)parts.push(document.createElement("br"),mk("span","muted",note));
  li.replaceChildren(...parts);
}
async function draw(){
  const s=await (await fetch("/api/setup")).json();
  const netMsg=s.online?"":"You are offline. Connect to the internet to download models; programs above can still be checked.";
  if(net.textContent!==netMsg)net.textContent=netMsg;
  syncList(programs,s.programs,p=>p.id,"No programs checked.",updateProgram);
  syncList(downloads,s.downloads,d=>d.id,"No downloads needed.",updateDownload);
}
async function drawAgents(){
  const list=(await (await fetch("/api/agents")).json()).agents;
  syncList(agents,list,a=>a.id,"None found. Install Claude Code (https://claude.com/claude-code) or Codex (https://developers.openai.com/codex), sign in, and it shows here. The rest of HomeStudio works without one.",updateAgent);
}
downloads.onclick=async e=>{
  const id=e.target&&e.target.dataset&&e.target.dataset.download;if(!id)return;
  await fetch("/api/setup/download/"+id,{method:"POST"});draw();
};
agents.onclick=async e=>{
  const t=e.target&&e.target.dataset;if(!t)return;
  if(t.signin){
    const r=await fetch("/api/setup/signin",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:t.signin})});
    const d=await r.json();agentnote.className=r.ok?"ok":"no";agentnote.textContent=d.message||"";return;
  }
  if(t.agent){
    const r=await fetch("/api/agents",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({id:t.agent})});
    agentnote.className="no";agentnote.textContent=r.ok?"":(await r.json()).message;drawAgents();
  }
};
go.onclick=async()=>{
  gonote.textContent="Starting…";
  const updateNotice=!!updates.checked;
  try{localStorage.setItem("homestudio.updateNotice",updateNotice?"on":"off")}catch{}
  const r=await fetch("/api/setup/continue",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({updateNotice})});
  if(r.ok)setTimeout(()=>location.href="/",1500);else gonote.textContent=(await r.json()).error;
};
(async function poll(){await Promise.all([draw(),drawAgents()].map(p=>p.catch(()=>{})));setTimeout(poll,1000)})();
</script>`;

/** Reads a small JSON object body when the request carries one, else null. */
async function jsonBody(req: IncomingMessage): Promise<Record<string, unknown> | null> {
  if (!req.headers["content-type"]?.startsWith("application/json")) return null;
  let body = "";
  for await (const chunk of req) if ((body += chunk).length > 10_000) return null;
  if (!body.trim()) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The id a choice names. Only a JSON body is read: another site's page can't send one here without being refused first. */
async function idIn(req: IncomingMessage): Promise<string | null> {
  const body = await jsonBody(req);
  return body && typeof body.id === "string" ? body.id : null;
}

/** The Setup HTTP server: serves the Setup page, model downloads, agent selection, and agent sign-in until "Open HomeStudio" hands off to `start`. */
export function createSetupServer(config: Config, start: () => Promise<void>, options: { env?: NodeJS.ProcessEnv; home?: string } = {}): Server {
  const downloads = modelDownloads(modelsDir(config.cacheDir), config.configuration);
  const state = new Map<string, { running: boolean; done: number; error: string | null }>();
  // A model's checksum reads its whole file (3 GB, most of a minute): one check per model, shared by the page's polls, and kept once it holds.
  const checks = new Map<string, Promise<boolean>>();
  const isHere = (d: (typeof downloads)[number]) => {
    if (state.get(d.id)?.running) return Promise.resolve(false);
    let check = checks.get(d.id);
    if (!check) {
      check = modelIsHere(d);
      checks.set(d.id, check);
      void check.then((here) => !here && checks.delete(d.id), () => checks.delete(d.id));
    }
    return check;
  };
  const reachable = async () => fetch("https://huggingface.co", { method: "HEAD", signal: AbortSignal.timeout(4000) }).then(() => true, () => false);
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "content-type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const url = req.url ?? "/";
    if (req.method === "GET" && url === "/api/setup") {
      return send(200, {
        online: await reachable(),
        programs: programsOf(config),
        downloads: await Promise.all(downloads.map(async (d) => ({ id: d.id, name: d.name, why: d.why, optional: Boolean(d.optional), bytes: d.bytes, here: await isHere(d), running: state.get(d.id)?.running ?? false, done: state.get(d.id)?.done ?? 0, error: state.get(d.id)?.error ?? null }))),
      });
    }
    if (req.method === "POST" && url === "/api/setup/signin") {
      const id = await idIn(req);
      if (id === null) return send(400, { message: "Name the agent to sign in to." });
      const { status, message } = await signInAgent(id, options);
      return send(status, { ok: status === 200, message });
    }
    // The engine's own two routes (agent/routes.ts), before there is an engine: the same list, and a choice it then starts with.
    if (url === "/api/agents") {
      try {
        if (req.method !== "POST") return send(200, await listAgents(config.file, null, options));
        const id = await idIn(req);
        return id === null ? send(400, { message: "Name the agent to use." }) : send(200, await chooseAgent(config.file, id, null, options));
      } catch (error) {
        return send(error instanceof AgentChoiceError ? error.status : 500, { message: (error as Error).message });
      }
    }
    if (req.method === "POST" && url.startsWith("/api/setup/download/")) {
      const m = downloads.find((d) => d.id === url.split("/").pop());
      if (!m) return send(404, { error: "No such download." });
      if (!state.get(m.id)?.running) {
        const s = { running: true, done: 0, error: null as string | null };
        state.set(m.id, s);
        downloadModel(m, (done) => (s.done = done)).catch((e: Error) => (s.error = /fetch failed|terminated|ENOTFOUND|ECONN|network/i.test(String(e.message) + String((e as { cause?: unknown }).cause)) ? "the network dropped; what arrived is kept, Retry carries on" : e.message)).finally(() => (s.running = false));
      }
      return send(200, { ok: true });
    }
    if (req.method === "POST" && url === "/api/setup/continue") {
      const body = await jsonBody(req);
      if (config.file && typeof body?.updateNotice === "boolean") {
        await saveSetting(config.file, "updateNotice", body.updateNotice).catch(() => {});
      }
      send(200, { ok: true });
      res.once("close", () => {
        server.close(() => void start().catch((e: Error) => console.error(e.message)));
        server.closeAllConnections();
      });
      return;
    }
    return send(200, SETUP_PAGE, "text/html; charset=utf-8");
  });
  return server;
}
