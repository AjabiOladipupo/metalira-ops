import "server-only";

/**
 * Lira's model settings (docs/LIRA_STAGE_1.md decisions 1 and 2). Three server-only variables
 * name an OpenAI-compatible endpoint, so OpenRouter, DeepInfra, Together or Anthropic all work by
 * configuration. The key is read here and in ./model.ts only, never logged, never sent to the
 * browser and never in a NEXT_PUBLIC_ variable. With any of the three missing, Lira is not
 * connected and the app works as before.
 */

export interface LiraConfig {
  baseURL: string;
  apiKey: string;
  model: string;
}

/** The model settings, or null when Lira isn't connected. */
export function liraConfig(env: NodeJS.ProcessEnv = process.env): LiraConfig | null {
  const baseURL = env.LIRA_MODEL_BASE_URL?.trim();
  const apiKey = env.LIRA_MODEL_API_KEY?.trim();
  const model = env.LIRA_MODEL?.trim();
  if (!baseURL || !apiKey || !model) return null;
  // Only https endpoints, so the key never travels in clear (http only for a local test server).
  let url: URL;
  try {
    url = new URL(baseURL);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  if (model.length > 120) return null;
  return { baseURL: url.toString().replace(/\/$/, ""), apiKey, model };
}

/** Whether Lira has a model to call. Safe to show anywhere: says nothing about the key. */
export function liraConnected(env: NodeJS.ProcessEnv = process.env): boolean {
  return liraConfig(env) !== null;
}

/**
 * Lira for supervisors in the worker app (slice L2.21, owner decision 2, changed by the owner on
 * 3 Dec 2026): on by default, with the server-only deploy flag `LIRA_SUPERVISORS=0` as a kill
 * switch. The company's own Lira switch must be on as well. Never a NEXT_PUBLIC_ variable.
 */
export function liraSupervisorsOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.LIRA_SUPERVISORS?.trim() !== "0";
}
