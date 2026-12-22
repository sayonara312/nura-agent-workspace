import {
  hydrateCircuitBreaker,
  hydrateProbeSnapshot,
  setProviderControlPlaneHooks,
} from "@/mastra/models/registry";
import { setExecutionTelemetryHook } from "@/mastra/models/runner";
import { hydrateVaultSecrets } from "@/mastra/models/secret-vault";
import {
  loadCircuitBreakerSnapshots,
  loadProbeSnapshots,
  persistTelemetryEvent,
  upsertCircuitBreakerSnapshot,
  upsertProbeSnapshot,
} from "./telemetry-repository";

let hydratePromise: Promise<void> | null = null;
let hooksRegistered = false;

function registerHooks(): void {
  if (hooksRegistered) return;
  hooksRegistered = true;

  setProviderControlPlaneHooks({
    onCircuitChange: (snapshot) => {
      void upsertCircuitBreakerSnapshot(snapshot).catch((err) => {
        console.error("[telemetry] failed to persist circuit breaker:", err);
      });
    },
    onProbeResult: (probe) => {
      void upsertProbeSnapshot(probe).catch((err) => {
        console.error("[telemetry] failed to persist probe snapshot:", err);
      });
    },
  });

  setExecutionTelemetryHook((event) => {
    void persistTelemetryEvent(event).catch((err) => {
      console.error("[telemetry] failed to persist execution telemetry:", err);
    });
  });
}

/**
 * Registers write-through SQLite hooks and hydrates in-memory circuit breakers
 * and probe snapshots from DB once per process so state survives restarts.
 */
export function ensureTelemetryHydrated(): Promise<void> {
  // Fail-closed: hydrate encrypted vault secrets before registering hooks or
  // querying DB so missing keys / tampered ciphertext surface immediately.
  hydrateVaultSecrets();
  registerHooks();
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        const [breakers, probes] = await Promise.all([
          loadCircuitBreakerSnapshots(),
          loadProbeSnapshots(),
        ]);
        for (const b of breakers) {
          hydrateCircuitBreaker(b);
        }
        for (const p of probes) {
          hydrateProbeSnapshot(p);
        }
      } catch (err) {
        console.error("[telemetry] failed to hydrate control plane from DB:", err);
      }
    })();
  }
  return hydratePromise;
}
