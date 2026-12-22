/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The engine this UI talks to through its proxy, `127.0.0.1:4710` unless HOMESTUDIO_ENGINE_PORT says otherwise. Set by vite.config.ts. */
  readonly HOMESTUDIO_ENGINE: string;
}
