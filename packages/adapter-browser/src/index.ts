import type { BrowserProducerSettings } from "@homestudio/contract/browser";
import type { Adapter } from "@homestudio/engine";
import { BrowserProducer, type BrowserProducerOptions } from "./producer";

/** Films a web app that is already running, through its recipe modules and HomeStudio's own Chromium. */
export function browserAdapter(options: BrowserProducerOptions = {}): Adapter {
  return {
    create: (producer) => {
      const { url, recipes, tsconfig, recorder, provider, films } = producer.settings;
      if (typeof url !== "string" || !/^https?:\/\//.test(url)) {
        throw new Error(`Producer ${producer.id} needs a "url" where its app answers, such as "http://localhost:4200".`);
      }
      const settings: BrowserProducerSettings = {
        url,
        ...(typeof recipes === "string" ? { recipes } : {}),
        ...(typeof tsconfig === "string" ? { tsconfig } : {}),
        ...(typeof recorder === "string" ? { recorder } : {}),
        ...(typeof provider === "string" ? { provider } : {}),
        ...(typeof films === "string" ? { films } : {}),
      };
      return new BrowserProducer(producer.id, producer.path, settings, { ...options, shotsDir: producer.shotsDir });
    },
    worker: "browser",
    label: "Web app",
  };
}

export { BrowserProducer, type BrowserProducerOptions } from "./producer";
export { checkParameters, withDefaults } from "./check";
