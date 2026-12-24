export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startPeriodicMemoryTelemetry } = await import("./lib/server/memory-telemetry");
    startPeriodicMemoryTelemetry({
      processName: "next-server",
      logImmediate: true,
      singletonKey: "next-server-periodic",
    });
  }
}
