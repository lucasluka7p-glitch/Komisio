export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** JSON endpoints used by both dashboards. Never automatically repeat a mutation. */
export async function api(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  if (typeof options.body === "string" && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  const read = (options.method ?? "GET").toUpperCase() === "GET";
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, read ? 30_000 : 120_000);
  try {
    const response = await fetch(path, { ...options, headers, signal: controller.signal });
    if (response.status === 204) return {};
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
      const message = typeof data?.error === "string" ? data.error : data?.error?.message || data?.message;
      throw new ApiError(response.status, message || (read
        ? "Le service est momentanément indisponible. Réessayez dans quelques instants."
        : "La réponse est incomplète. Vérifiez le résultat avant de réessayer."));
    }
    return data;
  } catch (error) {
    if (error instanceof ApiError || options.signal?.aborted) throw error;
    throw new ApiError(0, read
      ? "Connexion interrompue. Vérifiez votre connexion et réessayez."
      : "Connexion interrompue. Vérifiez le résultat avant de réessayer.");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}

export async function apiWithEtag(
  path: string,
  etag: string | null,
  options: RequestInit = {},
): Promise<{ notModified: true; etag: string | null } | { notModified: false; data: any; etag: string | null }> {
  const headers = new Headers(options.headers);
  if (etag) headers.set("if-none-match", etag);
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 30_000);
  try {
    const response = await fetch(path, { ...options, headers, signal: controller.signal });
    const nextEtag = response.headers.get("etag") || etag;
    if (response.status === 304) return { notModified: true, etag: nextEtag };
    const data = await response.json().catch(() => null);
    if (!response.ok || data === null) {
      const message = typeof data?.error === "string" ? data.error : data?.error?.message || data?.message;
      throw new ApiError(response.status, message || "Le service est momentanément indisponible. Réessayez dans quelques instants.");
    }
    return { notModified: false, data, etag: nextEtag };
  } catch (error) {
    if (error instanceof ApiError || options.signal?.aborted) throw error;
    throw new ApiError(0, "Connexion interrompue. Vérifiez votre connexion et réessayez.");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }
}
