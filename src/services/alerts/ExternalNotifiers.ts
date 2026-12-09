import type { CellAlert } from './AlertEngine';

export interface AlertNotifier { notify(alert: CellAlert): Promise<void>; }
export interface HttpNotifierConfig { endpoint: string; token?: string; fetcher?: typeof fetch; }

/** Adaptador opcional para endpoints propios (por ejemplo ntfy o un backend Telegram). */
export class HttpAlertNotifier implements AlertNotifier {
  private readonly fetcher: typeof fetch;
  constructor(private readonly config: HttpNotifierConfig) { this.fetcher = config.fetcher ?? fetch; }
  async notify(alert: CellAlert): Promise<void> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.config.token) headers.Authorization = `Bearer ${this.config.token}`;
    const response = await this.fetcher(this.config.endpoint, { method: 'POST', headers, body: JSON.stringify(alert) });
    if (!response.ok) throw new Error(`El conector de alertas respondió HTTP ${response.status}.`);
  }
}

export class NtfyNotifier implements AlertNotifier {
  private readonly fetcher: typeof fetch;
  constructor(private readonly topicUrl: string, fetcher: typeof fetch = fetch) { this.fetcher = fetcher; }
  async notify(alert: CellAlert): Promise<void> {
    const headers: Record<string, string> = { 'Content-Type': 'text/plain', Title: `Radar Mendoza: ${alert.risk}`, Tags: 'cloud,warning' };
    const response = await this.fetcher(this.topicUrl, { method: 'POST', headers, body: `${alert.cellId}: ${alert.risk}. ${alert.reasons.join(' ')}` });
    if (!response.ok) throw new Error(`ntfy respondió HTTP ${response.status}.`);
  }
}
