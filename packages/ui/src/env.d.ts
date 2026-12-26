/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The engine the dev server's proxy talks to, `127.0.0.1:4710` unless HOMESTUDIO_ENGINE_PORT says otherwise; empty in a build. Set by vite.config.ts; read it with `engineAddress` (lib/api.ts). */
  readonly HOMESTUDIO_ENGINE: string;
}
