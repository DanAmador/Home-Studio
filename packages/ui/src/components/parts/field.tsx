import { useId, type ComponentProps, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { FOCUS } from "./look";

/** What ties a control of your own to its label, hint and error. */
export type FieldControl = { id: string; "aria-describedby": string | undefined; "aria-invalid": true | undefined };

/**
 * A label that stays, and the control under it: a text input taking the input's own props, or what `children` draws with
 * the props it is handed (`{(control) => <Textarea {...control} />}`).
 */
export function Field({ label, hint, error, children, className, ...input }: Omit<ComponentProps<"input">, "id" | "children"> & { label: string; hint?: ReactNode; /** What is wrong with it, in words. */ error?: ReactNode; children?: (control: FieldControl) => ReactNode }) {
  const id = useId();
  const below = error || hint;
  const control: FieldControl = { id, "aria-describedby": below ? `${id}-below` : undefined, "aria-invalid": error ? true : undefined };
  return (
    <div className={cn("w-full min-w-0 type-body", className)}>
      <label htmlFor={id} className="mb-1.5 block">{label}</label>
      {children ? children(control) : <Input {...input} {...control} className={cn(FOCUS, "rounded-md border-border bg-card focus-visible:ring-0 dark:bg-card")} />}
      {below && <p id={`${id}-below`} className={cn("mt-1.5 type-small", error ? "text-destructive" : "text-muted-foreground")}>{below}</p>}
    </div>
  );
}
