import { device } from "@shared/device";

/** A display element as POST /api/display/draw takes it: text, rectangle, countdown, ... */
export type Element = { id: string } & Record<string, unknown>;

/**
 * Keeps track of what is on the displays and sends only the elements that changed. Each draw is an HTTP request to
 * the bar, so redrawing the whole screen every few seconds would waste its time.
 */
export class Screen {
  private sent = new Map<string, string>();
  private pending: { elements: Element[]; led: string | null } | null = null;
  private drawing = false;
  private wipe = false;

  private readonly app: string;

  constructor(app: string) {
    this.app = app;
  }

  /** Wipes the screen on the next draw and sends everything again: for a whole new screen, or after the bar cleared it. */
  reset(): void {
    this.wipe = true;
  }

  /** Shows exactly `elements`. `led` (#RRGGBBAA) also flashes the bar's light. Never throws. */
  draw(elements: Element[], led: string | null = null): void {
    this.pending = { elements, led: led ?? this.pending?.led ?? null };
    if (!this.drawing) void this.flush();
  }

  private async flush(): Promise<void> {
    this.drawing = true;
    while (this.pending) {
      const { elements, led } = this.pending;
      this.pending = null;
      try {
        await this.apply(elements, led);
      } catch (err) {
        console.error(`${this.app}: draw failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    this.drawing = false;
  }

  private async apply(elements: Element[], led: string | null): Promise<void> {
    if (this.wipe) {
      this.wipe = false;
      this.sent.clear();
      // Nothing to clear is fine too.
      await device.DisplayClear({ application_name: this.app }).catch(() => undefined);
    }
    const next = new Map(elements.map((e) => [e.id, JSON.stringify(e)] as [string, string]));
    const changed = elements.filter((e) => this.sent.get(e.id) !== next.get(e.id));
    const removed = [...this.sent.keys()].filter((id) => !next.has(id));
    // The light needs a draw request to ride on.
    if (led && changed.length === 0 && elements.length > 0) changed.push(elements[0]!);
    try {
      if (removed.length > 0) await device.DisplayClear({ application_name: this.app, element_ids: removed });
      if (changed.length > 0) await this.send(changed, led);
    } catch {
      // The bar refused a partial update (an element changed type, or one we remove is already gone).
      // Clear everything and draw the whole screen again.
      await device.DisplayClear({ application_name: this.app });
      if (elements.length > 0) await this.send(elements, led);
    }
    this.sent = next;
  }

  private async send(elements: Element[], led: string | null): Promise<void> {
    const body = { application_name: this.app, priority: 50, elements, ...(led ? { led_notification_color: led } : {}) };
    // busy-lib's element types are stricter than the firmware; these shapes follow the firmware's API.
    await device.DisplayDraw(body as never);
  }
}
