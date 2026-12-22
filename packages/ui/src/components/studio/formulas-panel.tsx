import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleCheck, Play, Save, Trash2 } from "lucide-react";
import type { CompositionDetail } from "@homestudio/contract/api";
import type { Formula } from "@homestudio/contract/formulas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, api, explain, retryReach } from "@/lib/api";
import { type Account, accountOf, formulaCounts, formulaSentence, partSaid, partsOf, saveState, takenBy } from "@/lib/formulas";
import { cn } from "@/lib/utils";
import type { Run } from "./composition-helpers";

/**
 * Formulas in the Project sheet (HomeStudio#128, map #118): what the composition is made of, kept under a name, and
 * a formula from the store applied to it. Both belong to the composition as a whole, beside its renders and formats.
 *
 * Saving is offered only when the composition says it is made of a block or a component (the engine refuses one
 * made of none with a 400, so the sheet says why instead). A formula is listed with what it is made of, in a line
 * ("title card with grain overlay, then end card") and its pieces, before it is applied; applying it says what it
 * came to, step by step. Applying is idempotent: `changed: false` reads as done, because the composition already
 * says what the formula says. A formula can be deleted from the store, after a question; the compositions it was
 * applied to keep what it put there.
 */
export function FormulasPanel({ detail, run }: { detail: CompositionDetail; run: Run }) {
  const queryClient = useQueryClient();
  const formulas = useQuery({ queryKey: ["formulas"], queryFn: () => api.formulas(), retry: retryReach });
  const list = formulas.data?.formulas ?? [];
  return (
    <div className="space-y-3 border-b px-3.5 py-3 text-xs">
      <SaveFormula detail={detail} formulas={list} saved={() => void queryClient.invalidateQueries({ queryKey: ["formulas"] })} />
      <div className="space-y-2">
        <h4 className="text-[11px] font-medium text-foreground">Apply one to {detail.name}</h4>
        {formulas.isError ? (
          <p role="alert" className="text-destructive">
            {explain(formulas.error).detail}
          </p>
        ) : formulas.isPending ? (
          <p className="text-muted-foreground">Reading the formulas…</p>
        ) : list.length === 0 ? (
          <p className="text-muted-foreground">No formula is saved yet. Save what a composition is made of above, and it can be applied to any other one.</p>
        ) : (
          <ul className="space-y-2">
            {list.map((f) => (
              <FormulaRow key={f.id} formula={f} detail={detail} run={run} removed={() => void queryClient.invalidateQueries({ queryKey: ["formulas"] })} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Saves what this composition is made of under a name; asks before it replaces a formula of that name. */
function SaveFormula({ detail, formulas, saved }: { detail: CompositionDetail; formulas: Formula[]; saved: () => void }) {
  const state = saveState(detail);
  const [name, setName] = useState("");
  const [working, setWorking] = useState(false);
  // The name a save was refused for, awaiting the owner's word that it may replace the one there.
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState<{ ok: boolean; words: string } | null>(null);
  const trimmed = name.trim();
  const named = /[a-z0-9]/i.test(trimmed);

  const save = async (replace: boolean) => {
    setWorking(true);
    setSaid(null);
    try {
      const formula = await api.saveFormula(detail.name, trimmed, replace);
      setAsking(null);
      setName("");
      setSaid({ ok: true, words: `Saved ${formula.name}: ${formulaSentence(formula)}.` });
      saved();
    } catch (error) {
      // A name taken is a question and not a failure: the formula is not rewritten by a save made in passing.
      if (error instanceof ApiError && error.status === 409 && !replace) {
        setSaid(null);
        setAsking(trimmed);
      } else setSaid({ ok: false, words: explain(error).detail });
    } finally {
      setWorking(false);
    }
  };
  const press = () => {
    const taken = takenBy(trimmed, formulas);
    if (taken) {
      setSaid(null);
      setAsking(trimmed);
    } else void save(false);
  };

  return (
    <div className="space-y-2">
      <h4 className="text-[11px] font-medium text-foreground">Save what {detail.name} is made of</h4>
      {state.can ? (
        <p className="text-muted-foreground">
          It is made of <span className="text-foreground">{state.words}</span>.
        </p>
      ) : (
        <p className="text-muted-foreground" data-why="nothing-to-save">
          {state.why}
        </p>
      )}
      <form
        className="flex items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (state.can && named && !working) press();
        }}
      >
        <Input
          value={name}
          disabled={!state.can}
          placeholder="Name this formula"
          aria-label="Name of the formula"
          className="h-7 flex-1 text-xs md:text-xs"
          onChange={(e) => {
            setName(e.target.value);
            setAsking(null);
          }}
        />
        <Button size="xs" type="submit" disabled={!state.can || !named || working} title={state.can ? (named ? "Keeps what this composition is made of under this name" : "Name it with at least one letter or digit") : state.why}>
          <Save className="size-3" /> Save
        </Button>
      </form>
      {asking !== null && (
        <div role="alertdialog" aria-label="Save over a formula" className="space-y-2 rounded-md border border-destructive/50 bg-destructive/[0.06] p-2.5">
          <p>
            A formula called {takenBy(asking, formulas)?.name ?? asking} is saved already. Saving over it replaces what it is made of with what {detail.name} is made of now.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="destructive" disabled={working} onClick={() => void save(true)}>
              Save over it
            </Button>
            <Button size="xs" variant="ghost" autoFocus onClick={() => setAsking(null)}>
              Keep it
            </Button>
          </div>
        </div>
      )}
      {said && (
        <p role="status" className={said.ok ? "flex items-start gap-1.5 text-emerald-500" : "text-destructive"}>
          {said.ok && <Check className="mt-0.5 size-3 shrink-0" />}
          {said.words}
        </p>
      )}
    </div>
  );
}

/** One formula: its name, what it is made of in a line and piece by piece, Apply with what applying came to under it, and Delete. */
function FormulaRow({ formula, detail, run, removed }: { formula: Formula; detail: CompositionDetail; run: Run; removed: () => void }) {
  const [working, setWorking] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [account, setAccount] = useState<Account | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const locked = !!detail.source;
  const parts = partsOf(formula);

  const apply = async () => {
    setWorking(true);
    setAccount(null);
    setFailed(null);
    try {
      const answer = await api.applyFormula(detail.name, formula.id);
      // A change is the composition after it, as every other change is; a `changed: false` answer is the composition as it was.
      if (answer.changed) await run(async () => answer.composition);
      setAccount(accountOf(answer, detail.name));
    } catch (error) {
      setFailed(explain(error).detail);
    } finally {
      setWorking(false);
    }
  };

  const remove = async () => {
    setWorking(true);
    setFailed(null);
    try {
      await api.removeFormula(formula.id);
      removed();
    } catch (error) {
      setFailed(explain(error).detail);
      setWorking(false);
    }
    setDeleting(false);
  };

  return (
    <li className="space-y-1.5 rounded-md border p-2.5" data-formula={formula.id}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-foreground" title={formula.name}>
            {formula.name}
          </div>
          <p className="text-muted-foreground">{formulaSentence(formula)}</p>
        </div>
        <Button size="xs" variant="outline" disabled={working || locked} onClick={() => void apply()} title={locked ? "A brought-in project is read-only" : `Apply ${formula.name} to ${detail.name}`}>
          <Play className="size-3" /> {working ? "Applying…" : "Apply"}
        </Button>
        {/* The store's, not this composition's, so a brought-in project's sheet can delete one too. */}
        <Button size="icon-xs" variant="ghost" disabled={working} aria-label={`Delete ${formula.name}`} title={`Deletes ${formula.name} from the store`} onClick={() => setDeleting(true)}>
          <Trash2 className="size-3" />
        </Button>
      </div>
      {deleting && (
        <div role="alertdialog" aria-label="Delete a formula" className="space-y-2 rounded-md border border-destructive/50 bg-destructive/[0.06] p-2.5">
          <p>Delete {formula.name}? It goes from every composition's list of formulas; the compositions it was applied to keep what it put there.</p>
          <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="destructive" disabled={working} onClick={() => void remove()}>
              Delete it
            </Button>
            <Button size="xs" variant="ghost" autoFocus onClick={() => setDeleting(false)}>
              Keep it
            </Button>
          </div>
        </div>
      )}
      <details className="text-[11px] text-muted-foreground">
        <summary className="cursor-pointer select-none outline-none hover:text-foreground focus-visible:text-foreground">
          {formulaCounts(formula)}, from {formula.from}
        </summary>
        <ol className="mt-1 list-decimal space-y-0.5 pl-4">
          {parts.map((p, i) => (
            <li key={i}>{partSaid(p)}</li>
          ))}
        </ol>
      </details>
      {failed && (
        <p role="alert" className="text-destructive">
          {failed}
        </p>
      )}
      {account && <AccountNote account={account} />}
    </li>
  );
}

/**
 * What applying came to. Nothing to do is done and says so in the green of a thing that worked, with the check of it;
 * a piece the cut had no place for is amber, since the rest was applied regardless.
 */
function AccountNote({ account }: { account: Account }) {
  const good = account.tone === "applied" || account.tone === "settled";
  return (
    <div role="status" data-account={account.tone} className={cn("space-y-1 rounded-md px-2 py-1.5", good ? "bg-emerald-500/10 text-emerald-500" : "bg-amber-400/10 text-amber-300")}>
      <p className="flex items-start gap-1.5 font-medium">
        {good && <CircleCheck className="mt-0.5 size-3.5 shrink-0" />}
        {account.headline}
      </p>
      {account.lines.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-[11px] text-foreground/80">
          {account.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
