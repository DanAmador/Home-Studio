import type { ReactNode } from "react";

/** Nothing here yet, or it couldn't be read: one sentence and always a way on, so `action` can't be left out. `error` has it read aloud at once. */
export function Notice({ title, children, action, error }: { title: string; /** A second line, when the first isn't enough. */ children?: ReactNode; /** A `Button`: Try again, Add footage. */ action: ReactNode; error?: boolean }) {
  return (
    <div role={error ? "alert" : undefined} className="flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2.5 type-body">
      <div className="min-w-0">
        <p>{title}</p>
        {children && <div className="text-muted-foreground">{children}</div>}
      </div>
      {action}
    </div>
  );
}
