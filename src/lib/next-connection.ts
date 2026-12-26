import { connection } from "next/server";

/**
 * Calls Next.js `connection()` to opt into dynamic rendering under
 * `cacheComponents: true`. When a route handler is invoked directly inside a
 * contract test (`tsx`, outside Next.js request AsyncLocalStorage), ignores
 * only the specific `next-dynamic-api-wrong-context` error.
 */
export async function ensureDynamicRequest(): Promise<void> {
  try {
    await connection();
  } catch (err) {
    if (
      err instanceof Error &&
      err.message.includes("next-dynamic-api-wrong-context")
    ) {
      return;
    }
    throw err;
  }
}
