import type { FastifyRequest } from "fastify";
import { runFile } from "./processes";

/**
 * The computer's own file window, opened by the engine (789): a browser never gives a page a file's path, so only this can
 * link a long show where it is. Answers the picked files' absolute paths, none when the owner closed it, and null where no
 * window can open (Linux, a session with no screen), where the page falls back to the browser's picker.
 */
export type FileWindow = () => Promise<string[] | null>;

const MAC = `activate
set picked to choose file with prompt "Choose videos" with multiple selections allowed
set said to ""
repeat with f in picked
set said to said & POSIX path of f & linefeed
end repeat
return said`;

const WINDOWS = `$ErrorActionPreference = 'Stop'
if (-not [Environment]::UserInteractive) { exit 3 }
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$window = New-Object System.Windows.Forms.OpenFileDialog
$window.Title = 'Choose videos'
$window.Multiselect = $true
$window.Filter = 'Videos|*.mp4;*.mov;*.m4v;*.webm;*.mkv|All files|*.*'
$front = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true }
if ($window.ShowDialog($front) -eq 'OK') { $window.FileNames }`;

type Run = (file: string, args: string[], done: (error: Error | null, stdout: string, stderr: string) => void) => void;
// Hidden, Windows may hide the file window itself too. No time limit: it stays open for as long as the owner looks for the files.
const run: Run = (file, args, done) => void runFile(file, args, { maxBuffer: 16 * 1024 * 1024, windowsHide: false }, done);

export function openFileWindow(platform: NodeJS.Platform = process.platform, exec: Run = run): Promise<string[] | null> {
  const command: [string, string[]] | null =
    platform === "darwin" ? ["osascript", ["-e", MAC]] : platform === "win32" ? ["powershell.exe", ["-NoProfile", "-STA", "-Command", WINDOWS]] : null;
  if (!command) return Promise.resolve(null);
  return new Promise((resolve) =>
    exec(...command, (error, stdout, stderr) => {
      // -128 is AppleScript's "User canceled".
      if (error) return resolve(/\(-128\)/.test(stderr) ? [] : null);
      resolve(stdout.split(/\r?\n/).filter((line) => line !== ""));
    }),
  );
}

const LOOPBACK = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/;

/** Whether a request comes from this machine itself: its socket is a loopback one, and no proxy says it passed it on for another. */
export function fromThisMachine(req: Pick<FastifyRequest, "ip" | "headers">): boolean {
  const passedOn = req.headers["x-forwarded-for"];
  const hops = (Array.isArray(passedOn) ? passedOn.join(",") : (passedOn ?? "")).split(",").map((h) => h.trim()).filter(Boolean);
  return !req.headers.forwarded && [req.ip, ...hops].every((address) => LOOPBACK.test(address));
}
