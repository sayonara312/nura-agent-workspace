export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.NURA_AUTOPILOT_TELEGRAM_TOKEN?.trim()) return;
  const { TelegramCompanion, resolveCompanionOptions } = await import("@/mastra/autopilot/companion");
  try {
    const options = resolveCompanionOptions(process.env);
    if (!options) return;
    // Not awaited: the server must not wait for a loop that never ends.
    void new TelegramCompanion(options).run();
    console.info(`[autopilot-companion] started${options.ownerId === null ? " in setup mode: send /start to the bot" : ""}`);
  } catch (err) {
    console.error("[autopilot-companion] not started:", err instanceof Error ? err.message : String(err));
  }
}
