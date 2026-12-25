/**
 * generationConfig adapté au modèle Gemini.
 * - Gemini 2.x / legacy : temperature 0 conservée.
 * - Gemini 3.x+ : temperature omise (dépréciée).
 * - gemini-3.8-flash : thinkingLevel "low" pour rester sous le timeout (le défaut "medium" est trop lent, "minimal" est refusé).
 */
export function geminiGenerationConfig<T extends Record<string, unknown>>(model: string, base: T): T & { temperature?: number; thinkingConfig?: { thinkingLevel: "low" } } {
  const normalized = model.trim().replace(/^models\//i, "");
  const config: Record<string, unknown> = { ...base };
  delete config.temperature;
  delete config.thinkingConfig;
  if (!/^gemini-3(?:\.|$|-)/i.test(normalized)) config.temperature = 0;
  if (/^gemini-3\.8-flash(?:$|-)/i.test(normalized)) config.thinkingConfig = { thinkingLevel: "low" };
  return config as T & { temperature?: number; thinkingConfig?: { thinkingLevel: "low" } };
}
