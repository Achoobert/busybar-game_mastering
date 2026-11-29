import { device } from "@shared/device";
import manifest from "./appmeta/manifest.json";

/** The values saved on the app's settings page, by field id (see appmeta/settings.json). */
export type Values = Record<string, unknown> | null;

/**
 * Asks the bar for this app's saved settings. Returns null when the bar does not answer, so the app runs on its
 * defaults. Settings are read once at start; the settings page restarts the app after a change.
 */
export async function readSettings(): Promise<Values> {
  try {
    const answer = await device.AppsSettingsGet({ app_id: manifest.id });
    return (answer.values as Record<string, unknown> | undefined) ?? null;
  } catch (err) {
    console.error(`${manifest.id}: no settings, using defaults: ${String(err)}`);
    return null;
  }
}

export const getString = (v: Values, key: string, fallback: string): string => {
  const value = v?.[key];
  return typeof value === "string" ? value.trim() : fallback;
};

export const getInt = (v: Values, key: string, fallback: number, min: number, max: number): number => {
  const value = v?.[key];
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.round(Math.min(max, Math.max(min, value)));
};

export const getBool = (v: Values, key: string, fallback: boolean): boolean => {
  const value = v?.[key];
  return typeof value === "boolean" ? value : fallback;
};

/** A color setting as the display wants it: #RRGGBBAA. The page may save #RRGGBB. */
export const getColor = (v: Values, key: string, fallback: string): string => {
  const value = v?.[key];
  if (typeof value !== "string") return fallback;
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.toUpperCase();
  if (/^#[0-9a-f]{6}$/i.test(value)) return `${value}FF`.toUpperCase();
  return fallback;
};
