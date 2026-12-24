import type { FastifyInstance, FastifyReply } from "fastify";
import type { AgentJob, AgentSignIn, AgentsView, ComposeRequest, VariationsRequest } from "@homestudio/contract/api";
import type { AgentConfig } from "../config";
import { AgentChoiceError, chooseAgent, listAgents } from "./choose";
import { AgentRequestError, type AgentLane } from "./lane";
import type { ScanOptions } from "./scan";
import type { LiveAgent } from "./live";
import { NO_AGENT } from "./session";
import { signInAgent } from "./sign-in";

const ERROR_OF = { 404: "not_found", 409: "conflict", 500: "failed" } as const;

const variationsBody = {
  type: "object",
  required: ["producer", "recipe", "prompt", "values"],
  properties: {
    producer: { type: "string" },
    recipe: { type: "string", minLength: 1 },
    prompt: { type: "string", minLength: 1, maxLength: 4000 },
    values: { type: "object" },
    fromShot: { type: "string", minLength: 1 },
  },
} as const;

/**
 * The agents on this machine (777): the list Setup, Settings and Find clips show, and the one to use, written in the settings file
 * and used at once (788). It takes only an agent it found, by its id, never a command from the caller.
 */
export function registerAgents(app: FastifyInstance, live: LiveAgent, config: { agent: AgentConfig | null; file?: string }, scan?: ScanOptions): void {
  const { file } = config;
  app.get("/api/agents", async (): Promise<AgentsView> => listAgents(file, config.agent, scan));
  app.post<{ Body: { id: string } }>(
    "/api/agents",
    { schema: { body: { type: "object", required: ["id"], additionalProperties: false, properties: { id: { type: "string", minLength: 1 } } } } },
    async (req, reply) => {
      try {
        await chooseAgent(file, req.body.id, config.agent, scan);
        await live.adopt();
        return await listAgents(file, config.agent, scan);
      } catch (error) {
        if (error instanceof AgentChoiceError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
        throw error;
      }
    },
  );
  /** Opens an installed agent's own sign-in, which finishes in the browser (755). It takes an id it found, never a command. */
  app.post<{ Body: { id: string } }>(
    "/api/agents/signin",
    { schema: { body: { type: "object", required: ["id"], additionalProperties: false, properties: { id: { type: "string", minLength: 1 } } } } },
    async (req, reply): Promise<AgentSignIn> => {
      const { status, message } = await signInAgent(req.body.id, scan);
      if (status !== 200) return reply.code(status).send({ error: ERROR_OF[status], message }) as never;
      return { message };
    },
  );
}

/**
 * The agent lane's routes (HomeStudio#37). Without an agent in the config (and none from a shell),
 * every one answers 503 `no_agent`, so the UI can say what to add.
 */
export function registerAgent(app: FastifyInstance, laneNow: () => AgentLane | null): void {
  const refuse = (reply: FastifyReply, error: unknown) => {
    if (error instanceof AgentRequestError) return reply.code(error.status).send({ error: ERROR_OF[error.status], message: error.message });
    throw error;
  };
  /** Runs `answer` with the lane, or says there is none. */
  const withLane =
    <R>(answer: (lane: AgentLane, req: R, reply: FastifyReply) => unknown) =>
    async (req: R, reply: FastifyReply) => {
      const lane = laneNow();
      if (!lane) {
        return reply.code(503).send({ error: "no_agent", message: NO_AGENT });
      }
      try {
        return await answer(lane, req, reply);
      } catch (error) {
        return refuse(reply, error);
      }
    };

  /** Queues a session that proposes cases for a recipe. Answered once the job is written down. */
  app.post<{ Body: VariationsRequest }>(
    "/api/agent/variations",
    { schema: { body: variationsBody } },
    withLane(async (lane, req: { body: VariationsRequest }, reply) => {
      const job = lane.enqueue(req.body);
      await lane.flush();
      return reply.code(202).send(job);
    }),
  );

  const composeBody = {
    type: "object",
    required: ["composition", "brief"],
    properties: { composition: { type: "string", minLength: 1 }, brief: { type: "string", minLength: 1, maxLength: 4000 } },
  } as const;

  /** Queues a session that edits a composition from a brief (issue #30). Answered once the job is written down. */
  app.post<{ Body: ComposeRequest }>(
    "/api/agent/compose",
    { schema: { body: composeBody } },
    withLane(async (lane, req: { body: ComposeRequest }, reply) => {
      const job = lane.enqueueCompose(req.body);
      await lane.flush();
      return reply.code(202).send(job);
    }),
  );

  app.get("/api/agent/jobs", withLane((lane): AgentJob[] => lane.list()));

  app.get<{ Params: { id: string } }>(
    "/api/agent/jobs/:id",
    withLane((lane, req: { params: { id: string } }, reply) => lane.get(req.params.id) ?? reply.code(404).send({ error: "not_found", message: `No agent job "${req.params.id}".` })),
  );

  app.post<{ Params: { id: string } }>(
    "/api/agent/jobs/:id/cancel",
    withLane((lane, req: { params: { id: string } }) => lane.cancel(req.params.id)),
  );
}
