import { type SyntheticEvent, useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ValueKind, Workflow, WorkflowNode, WorkflowStep } from "@homestudio/contract/api";
import { Button } from "@/components/parts";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, retryReach } from "@/lib/api";
import { workflowsHref } from "@/lib/route";
import { aboutParts, askedOf, askParam, callsOf, isJsonParam, paletteName, pinParam, placeholderRows, plainAbout, type PortMap, setParam, wordRows } from "./graph";
import { KindBadge } from "./states";

interface Schema {
  type?: string;
  enum?: unknown[];
  default?: unknown;
  description?: string;
  minimum?: number;
  maximum?: number;
}

/** Stands for "the node's own default" in a Select, which can't hold an empty value. */
const DEFAULT = "__default__";

function Pick({ value, options, onChange, label }: { value: string | undefined; options: { value: string; label: string }[]; onChange: (v: string | undefined) => void; label: string }) {
  return (
    <Select value={value ?? DEFAULT} onValueChange={(v) => onChange(v === DEFAULT ? undefined : v)}>
      <SelectTrigger size="sm" className="w-full type-small" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={DEFAULT} className="type-small text-muted-foreground">
          not set
        </SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} className="type-small">
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The editor of a pinned param's value, by what its schema and name say it is. */
function ParamEditor({ workflow, step, name, schema, readOnly, onChange }: { workflow: Workflow; step: WorkflowStep; name: string; schema: Schema; readOnly: boolean; onChange: (value: unknown) => void }) {
  const preps = useQuery({ queryKey: ["preps"], queryFn: api.preps, retry: retryReach, enabled: step.node === "prep" && name === "recipe" });
  const workflows = useQuery({ queryKey: ["workflows"], queryFn: api.workflows, retry: retryReach, enabled: step.node === "workflow" && name === "workflow" });
  const brands = useQuery({ queryKey: ["brands"], queryFn: api.brands, retry: retryReach, enabled: name === "brand" });
  const value = step.params?.[name];
  const text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  const placeholder = schema.default === undefined ? "" : String(typeof schema.default === "string" ? schema.default : JSON.stringify(schema.default));

  if (step.node === "prep" && name === "recipe") return <Pick label={name} value={text || undefined} onChange={onChange} options={(preps.data?.preps ?? []).map((p) => ({ value: p.id, label: p.name === p.id ? p.id : `${p.name} (${p.id})` }))} />;
  if (step.node === "workflow" && name === "workflow") return <Pick label={name} value={text || undefined} onChange={onChange} options={(workflows.data ?? []).filter((w) => w.id !== workflow.id && (!w.hidden || w.id === text)).map((w) => ({ value: w.id, label: w.id }))} />;
  if (name === "brand") return <Pick label={name} value={text || undefined} onChange={onChange} options={(brands.data?.brands ?? []).map((b) => ({ value: b.id, label: b.name === b.id ? b.id : `${b.name} (${b.id})` }))} />;
  if (schema.enum) return <Pick label={name} value={text || undefined} onChange={onChange} options={schema.enum.map((v) => ({ value: String(v), label: String(v) }))} />;
  if (schema.type === "boolean") return <Switch size="sm" aria-label={name} checked={value === undefined ? schema.default === true : value === true} onCheckedChange={onChange} />;
  if (schema.type === "integer" || schema.type === "number")
    return <Input type="number" readOnly={readOnly} aria-label={name} className="h-8 type-small" min={schema.minimum} max={schema.maximum} value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
  if (schema.type === "string") {
    const long = name === "prompt" || placeholder.length > 60 || (schema.description ?? "").toLowerCase().includes("prompt");
    return long ? <Textarea readOnly={readOnly} aria-label={name} className={`type-small ${name === "prompt" ? "max-h-96 min-h-80 overflow-y-auto" : "min-h-40"}`} value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} /> : <Input readOnly={readOnly} aria-label={name} className="h-8 type-small" value={text} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />;
  }
  // ponytail: an object or a list is edited as JSON text and applied once it parses; a structured editor waits for a node that needs one.
  return (
    <Textarea
      readOnly={readOnly}
      aria-label={name}
      className="min-h-20 type-small"
      key={text}
      defaultValue={text}
      placeholder={placeholder}
      onBlur={(e) => {
        try {
          onChange(e.target.value.trim() === "" ? undefined : JSON.parse(e.target.value));
        } catch {
          e.target.value = text;
        }
      }}
    />
  );
}

/**
 * The selected step: its kind (and, in a built-in, Edit a copy), name, one sentence of what its node does (the rest under More), then its params as
 * fields, each with a switch between pinned (the value is in the file) and ask at Run (the param is left open: it becomes an input of the run, and of
 * a step of a workflow that holds this one). A Prompt step puts its prompt first and tall, then what each `{placeholder}` becomes, the preset's words
 * and the Claude calls it makes. A param that is JSON (an object or a list) is under Advanced. In a built-in the fields are read only: a click or a key
 * in one calls `onTouch` with its name (the editor offers the copy) and `onEditCopy` makes it; `focus` names the field to focus on mount.
 */
export function SidePanel({ workflow, step, node, ports, readOnly = false, focus, onChange, onRemove, onEditCopy, onTouch }: { workflow: Workflow; step: WorkflowStep; node: WorkflowNode | undefined; ports: PortMap; readOnly?: boolean; focus?: string | null; onChange: (workflow: Workflow) => void; onRemove: () => void; onEditCopy: () => void; onTouch: (field?: string) => void }) {
  const schema = (node?.params.properties ?? {}) as Record<string, Schema>;
  const asked = askedOf(step, ports[step.id]);
  const required = ((node?.params.required as string[] | undefined) ?? []);
  const ref = useRef<HTMLDivElement>(null);
  // A built-in's fields are read, not changed: whatever the owner does to one offers the copy, and no change goes through.
  const change = (next: Workflow) => (readOnly ? onTouch() : onChange(next));
  const touched = (e: SyntheticEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest("summary")) return;
    if (!el.closest("input, textarea")) {
      e.preventDefault();
      e.stopPropagation();
    }
    onTouch(el.closest<HTMLElement>("[data-param]")?.dataset.param);
  };

  const names = Object.keys(schema);
  // The registry may load after the panel mounts: its fields then exist, and the one asked for takes focus.
  useEffect(() => {
    const field = focus ? ref.current?.querySelector(`[data-param="${CSS.escape(focus)}"]`) : null;
    (field?.querySelector<HTMLElement>("input:not([aria-hidden]), textarea, [role=combobox]") ?? field?.querySelector<HTMLElement>("[role=switch]"))?.focus();
  }, [focus, names.length]);
  const prompt = node?.kind === "prompt" && schema.prompt?.type === "string" ? "prompt" : null;
  const promptText = prompt ? (typeof step.params?.prompt === "string" ? step.params.prompt : typeof schema.prompt!.default === "string" ? schema.prompt!.default : "") : "";
  const advanced = names.filter((n) => isJsonParam(schema[n]!));
  const fields = names.filter((n) => n !== prompt && !advanced.includes(n));
  const marks = prompt && "marks" in schema ? wordRows(step.params?.marks ?? schema.marks!.default, (step.params?.curve ?? schema.curve?.default) as unknown) : [];
  const calls = prompt && node ? callsOf(node.id) : undefined;
  const about = node ? aboutParts(node.about) : null;
  const shownName = paletteName(node, step.node);
  const summary = node?.summary ?? (node ? plainAbout(node.about) : "This node is not in the registry.");

  const param = (name: string) => {
    const s = schema[name]!;
    const open = name in asked;
    const kind: ValueKind = name === "brand" ? "brand" : "text";
    return (
      <div key={name} data-param={name} className="space-y-1.5">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate type-small">
            {name}
            {required.includes(name) && <span className="text-destructive"> *</span>}
          </span>
          {!workflow.prep && (
            <>
              <span className="type-small text-muted-foreground">Ask when run</span>
              <Switch size="sm" aria-label={`Ask ${name} when run`} checked={open} onCheckedChange={(on) => change(on ? askParam(workflow, step.id, name, kind) : pinParam(workflow, step.id, name, ports))} />
            </>
          )}
        </div>
        {open ? (
          <div className="space-y-1.5">
            <p className="type-small text-primary">Ask when run: the run input "{asked[name]}" ({workflow.inputs?.[asked[name]!] ?? kind})</p>
            {(["label", "example"] as const).map((field) => (
              <label key={field} className="block space-y-0.5">
                <span className="type-small font-semibold text-muted-foreground">{field}</span>
                <Input className="h-7 type-small" aria-label={`${field} of ${name}`} readOnly={readOnly} placeholder={field === "label" ? asked[name] : "e.g. a value"} value={workflow.form?.[asked[name]!]?.[field] ?? ""} onChange={(e) => change({ ...workflow, form: { ...workflow.form, [asked[name]!]: { ...workflow.form?.[asked[name]!], [field]: e.target.value || undefined } } })} />
              </label>
            ))}
          </div>
        ) : <ParamEditor workflow={workflow} step={step} name={name} schema={s} readOnly={readOnly} onChange={(v) => change(setParam(workflow, step.id, name, v))} />}
      </div>
    );
  };

  return (
    <section aria-label={`Step ${step.id}`} className="space-y-4">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          {node?.kind ? <KindBadge kind={node.kind} /> : <p className="type-small font-semibold text-muted-foreground">workflow</p>}
          {readOnly && (
            <Button className="ml-auto" onClick={onEditCopy}>
              Edit a copy
            </Button>
          )}
        </div>
        <h3 className="type-body">{shownName}</h3>
        {step.id !== step.node && step.id !== shownName && <p className="type-small text-muted-foreground">{step.id}</p>}
        <p className="type-small leading-snug text-muted-foreground">{summary}</p>
        {step.node === "prep" && typeof step.params?.recipe === "string" && (
          <a href={workflowsHref(`prep-${step.params.recipe}`)} className="inline-block type-small underline underline-offset-4 hover:text-foreground">
            Open its steps ▸
          </a>
        )}
        {about?.more && (
          <details className="type-small leading-snug text-muted-foreground">
            <summary className="type-small font-semibold text-muted-foreground cursor-pointer">More</summary>
            <p className="mt-1">{about.more}</p>
          </details>
        )}
      </header>
      <div ref={ref} className="space-y-4" onPointerDownCapture={readOnly ? touched : undefined} onClickCapture={readOnly ? touched : undefined} onKeyDownCapture={readOnly ? (e) => (e.key.length === 1 || ["Enter", "Backspace", "Delete"].includes(e.key)) && !e.metaKey && !e.ctrlKey && touched(e) : undefined}>
        {prompt && param(prompt)}
        {prompt && placeholderRows(step.node, promptText).length > 0 && (
          <section aria-label="Placeholders" className="space-y-1">
            <p className="type-small font-semibold text-muted-foreground">What each {"{placeholder}"} becomes</p>
            {placeholderRows(step.node, promptText).map((r) => (
              <div key={r.name} className="flex gap-2 border-b py-1 type-small leading-snug">
                <span className={`w-28 shrink-0 break-words ${r.unknown ? "text-destructive" : "text-chart-5"}`}>{`{${r.name}}`}</span>
                <span className={r.unknown ? "text-destructive" : "text-muted-foreground"}>{r.becomes}</span>
              </div>
            ))}
          </section>
        )}
        {marks.length > 0 && (
          <section aria-label="Preset words" className="space-y-1">
            <p className="type-small font-semibold text-muted-foreground">Preset words</p>
            {marks.map((m) => (
              <div key={m.name} className="flex gap-2 border-b py-1 type-small leading-snug">
                <span className="w-28 shrink-0 break-words">{m.name}</span>
                <span className="line-clamp-2 text-muted-foreground" title={m.says}>{m.says}</span>
              </div>
            ))}
          </section>
        )}
        {calls && <p className="type-small text-muted-foreground">Claude calls: {calls}</p>}
        {fields.map(param)}
        
        {advanced.length > 0 && (
          <details open={focus && advanced.includes(focus) ? true : undefined} className="space-y-4 border-t pt-2">
            <summary className="type-small font-semibold text-muted-foreground cursor-pointer">Advanced (JSON)</summary>
            <div className="mt-3 space-y-4">{advanced.map(param)}</div>
          </details>
        )}
      </div>
      {!readOnly && (
        <Button onClick={onRemove}>
          Remove step
        </Button>
      )}
    </section>
  );
}
