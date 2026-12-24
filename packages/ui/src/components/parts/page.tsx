import type { ReactNode } from "react";

/** Every page starts here: its title, its one main button and the margin round everything on it. */
export function Page({ title, action, children }: { title: string; /** The page's main `Button`, one at most. */ action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mx-auto max-w-[1680px] p-6 type-body">
      <div className="mb-4 flex min-h-8 flex-wrap items-center gap-3">
        <h1 className="mr-auto min-w-0 type-heading font-semibold tracking-tight wrap-break-word">{title}</h1>
        {action}
      </div>
      {children}
    </div>
  );
}
