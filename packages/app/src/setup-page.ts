import { createServer, type IncomingMessage, type Server } from "node:http";
import { programsOf, type Config } from "@homestudio/engine";
import { AgentChoiceError, chooseAgent, listAgents } from "../../engine/src/agent/choose";
import { saveSetting } from "../../engine/src/config";
import { signInAgent } from "../../engine/src/agent/sign-in";

/** The first start's Setup page: programs found, the AI agent to use, Open HomeStudio. Models are downloaded in the studio itself (`ModelsNotice`). Its script is checked by test/setup-page.test.ts. */
export const SETUP_PAGE = `<!doctype html><html lang=en><meta charset=utf-8><title>HomeStudio Setup</title>
<style>body{font:15px/1.5 system-ui;max-width:720px;margin:40px auto;padding:0 16px;color:#222}li{margin:10px 0}.ok{color:#0a7d33}.no{color:#b3261e}.muted{color:#555}
button{font:inherit;padding:4px 12px;cursor:pointer}</style>
<main>
<h1>HomeStudio Setup</h1>
<h2>Programs</h2><ul id=programs><li data-empty=1>Checking…</li></ul>
<h2>AI agent</h2><p>Finding clips and asking for changes run on an AI agent installed on this computer. Pick the one to use.</p><ul id=agents><li data-empty=1>Checking…</li></ul><p id=agentnote aria-live=polite></p>
<p><label><input id=updates type=checkbox checked> Show a notice when a new version is available</label> <span class=muted>(checks GitHub's latest release; sends nothing about you)</span></p>
<p><button id=go>Open HomeStudio</button> <span id=gonote aria-live=polite></span></p>
</main>
<script>
const mk=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e};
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
  syncList(programs,s.programs,p=>p.id,"No programs checked.",updateProgram);
}
async function drawAgents(){
  const list=(await (await fetch("/api/agents")).json()).agents;
  syncList(agents,list,a=>a.id,"None found. Install Claude Code (https://claude.com/claude-code) or Codex (https://developers.openai.com/codex), sign in, and it shows here. The rest of HomeStudio works without one.",updateAgent);
}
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

/** The Setup HTTP server: serves the Setup page, agent selection, and agent sign-in until "Open HomeStudio" hands off to `start`. */
export function createSetupServer(config: Config, start: () => Promise<void>, options: { env?: NodeJS.ProcessEnv; home?: string } = {}): Server {
  const server = createServer(async (req, res) => {
    const send = (code: number, body: unknown, type = "application/json") => {
      res.writeHead(code, { "content-type": type });
      res.end(typeof body === "string" ? body : JSON.stringify(body));
    };
    const url = req.url ?? "/";
    if (req.method === "GET" && url === "/api/setup") {
      return send(200, { programs: programsOf(config) });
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
