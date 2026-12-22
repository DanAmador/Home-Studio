import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * The app's own question and notice, in place of the browser's: a dialog that names what it does, keeps the keyboard inside it,
 * closes on Escape and hands focus back to what had it. In a root of its own, so any handler can await it.
 */
function open(message: string, yes: string, cancel: boolean): Promise<boolean> {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  // Asked from a menu, the item goes with the menu: the button that opened it is what gets the focus back.
  const active = document.activeElement as HTMLElement | null;
  const menu = active?.closest('[role="menu"]')?.getAttribute("aria-labelledby");
  const before = menu ? document.getElementById(menu) : active;
  return new Promise((resolve) => {
    const done = (answer: boolean) => {
      flushSync(() => root.unmount());
      host.remove();
      if (before?.isConnected) before.focus();
      resolve(answer);
    };
    // After the event that asked has finished, so a menu closing behind it doesn't take the focus back.
    setTimeout(() =>
      root.render(
        <Dialog open onOpenChange={(still) => !still && done(false)}>
          <DialogContent role="alertdialog" showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>{cancel ? `${yes}?` : "That didn't work"}</DialogTitle>
              <DialogDescription>{message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              {cancel && (
                <Button variant="outline" onClick={() => done(false)}>
                  Cancel
                </Button>
              )}
              <Button onClick={() => done(true)}>{yes}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>,
      ),
    );
  });
}

/** Asks before doing something; `action` is what the confirming button does, in the words of what was asked. */
export const ask = (message: string, action: string): Promise<boolean> => open(message, action, true);

/** Says that something failed. */
export const tell = async (message: string): Promise<void> => void (await open(message, "OK", false));
