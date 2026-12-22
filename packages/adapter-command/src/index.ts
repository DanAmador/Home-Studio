import type { Adapter } from "@homestudio/engine";
import { CommandProducer, type CommandProducerOptions } from "./producer";

/** Films a project through its own command line: `"command": ["program", "arg"]` in its config entry, run in its folder. */
export function commandAdapter(options: CommandProducerOptions = {}): Adapter {
  return {
    create: (producer) => {
      const { command } = producer.settings;
      if (!Array.isArray(command) || command.length === 0 || !command.every((part) => typeof part === "string" && part !== "")) {
        throw new Error(`Producer ${producer.id} needs a "command": the program and its arguments, such as ["node", "homestudio/producer.mjs"], run in its folder.`);
      }
      return new CommandProducer(producer.id, producer.path, command as string[], options);
    },
    worker: "command line",
    label: "Command",
  };
}

export { CommandProducer, CommandFailed, type CommandProducerOptions } from "./producer";
