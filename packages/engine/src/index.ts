/** The engine's library entry. It names no platform: HomeStudio's app (`@homestudio/app`) and any shell register the adapters. */
export { createEngine, type Engine, type EngineOptions } from "./server";
export { loadConfig, resolveConfig, ConfigError, type AgentConfig, type Config, type ResolvedProducer } from "./config";
export type { Adapter, Adapters } from "./adapter";
export { ContractViolation, ProducerUnavailable } from "./errors";
// What an adapter builds on: a process check, a finished shot in a folder, and the contract's schema.
export { pidAlive } from "./process";
export { commandOfPid, launchOf, reveal, revealCommand, runFile, startProgram, stopPid, stopTree } from "./processes";
export { finishedShot } from "./shots";
export { whyInvalid, type Def } from "./validate";
export { StoreBusy } from "./queue-files";
export { StoreError } from "./store";
export { caffeinate, type KeepAwake } from "./awake";
export type { AgentSessions, AgentTurn, TurnAnswer } from "./agent/session";
export { ClaudeCli } from "./agent/claude-cli";
export { AgyCli } from "./agent/agy-cli";
export { createAgentSessions } from "./agent/create-agent";
export { programsOf } from "./programs";
