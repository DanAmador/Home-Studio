import { Button } from "@/components/ui/button";
import { explain } from "@/lib/api";
import { homeHref } from "@/lib/route";

/** A page-sized message in the middle of the screen: nothing here yet, or why it can't be shown. */
export function Notice({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="mx-auto mt-24 max-w-md px-5 text-center">
      <h2 className="font-display text-3xl">{title}</h2>
      {children && <div className="mt-3 space-y-1.5 text-sm text-muted-foreground">{children}</div>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** A page whose read failed: why, in words, Try again, and the way home (the studio's pages have no header to leave by). The one notice every page shows for it. */
export function TryAgainNotice({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { title, detail } = explain(error);
  return (
    <Notice
      title={title}
      action={
        <div className="flex items-center justify-center gap-4">
          <Button variant="outline" onClick={onRetry}>
            Try again
          </Button>
          <a href={homeHref} className="text-sm text-primary underline-offset-4 hover:underline">
            Projects
          </a>
        </div>
      }
    >
      <p>{detail}</p>
    </Notice>
  );
}
