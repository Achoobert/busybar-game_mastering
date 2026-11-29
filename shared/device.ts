/**
 * A small client for the bar's own HTTP API, made with plain `fetch`.
 *
 * Not busy-lib's `BusyBar`: it gives every request a 3 s timeout built on `AbortController` and `DOMException`, which
 * are empty stubs on the bar. When the app is busy for longer than that (reading a large calendar), the timer fires,
 * calls `undefined` and logs "Uncaught: TypeError: Expected a function"; then its `clearTimeout` hits a timer that has
 * already run, and the firmware logs "Interval with ID N is not found". Its error path also needs `Response.clone()`,
 * which the bar does not have. The paths and bodies here are the same ones busy-lib sends.
 */

const BASE = `${/^https?:\/\//i.test(__BUSY_ADDR__) ? "" : "http://"}${__BUSY_ADDR__.trim().replace(/\/+$/, "")}/api`;

type Body = Record<string, unknown>;

async function call<T = unknown>(method: string, path: string, body?: Body): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status}${text ? ` ${text.trim()}` : ""}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Shared device client. */
export const device = {
  /** POST /api/display/draw. */
  DisplayDraw: (body: { application_name: string; elements: Body[]; priority?: number } & Body) =>
    call("POST", "/display/draw", { ...body, priority: body.priority ?? 50 }),

  /** DELETE /api/display/draw: all of the app's elements, or only `element_ids`. */
  DisplayClear: (body: { application_name?: string; element_ids?: string[] } = {}) => call("DELETE", "/display/draw", body),

  /** POST /api/audio/play: a file of the app (`path`) or of the bar (`stock_path`). */
  AudioPlay: (body: { application_name: string; path?: string; stock_path?: string }) => call("POST", "/audio/play", body),

  /** GET /api/apps/settings: the app's saved settings document. */
  AppsSettingsGet: ({ app_id }: { app_id: string }) =>
    call<{ values?: Record<string, unknown> } & Body>("GET", `/apps/settings?app_id=${encodeURIComponent(app_id)}`),

  /** GET /api/wifi/status. */
  WifiStatusGet: () => call<{ state?: string } & Body>("GET", "/wifi/status"),
};
