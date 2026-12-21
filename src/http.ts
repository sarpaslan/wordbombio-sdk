import { WordBombError } from "./errors.js";
import type { Session } from "./session.js";
import { httpError, readBody } from "./util.js";

export type Service = "game" | "social" | "player";

export type Query = Record<string, string | number | boolean | undefined>;

export function withQuery(route: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value));
  const text = params.toString();
  return text ? `${route}?${text}` : route;
}

export class Http {
  constructor(
    private readonly session: Session,
    private readonly timeoutMs?: number,
  ) {}

  async request<T>(service: Service, route: string, method = "GET", body?: unknown): Promise<T> {
    let res = await this.send(service, route, method, body);
    if (res.status === 401) {
      await this.session.refresh();
      res = await this.send(service, route, method, body);
    }
    const { data, text } = await readBody(res);
    if (!res.ok) throw httpError(route.split("?")[0] ?? route, res, data, text);
    return data as T;
  }

  get<T>(service: Service, route: string, query: Query = {}): Promise<T> {
    return this.request<T>(service, withQuery(route, query));
  }

  post<T>(service: Service, route: string, body: unknown = {}): Promise<T> {
    return this.request<T>(service, route, "POST", body);
  }

  put<T>(service: Service, route: string, body: unknown = {}): Promise<T> {
    return this.request<T>(service, route, "PUT", body);
  }

  patch<T>(service: Service, route: string, body: unknown = {}): Promise<T> {
    return this.request<T>(service, route, "PATCH", body);
  }

  delete<T>(service: Service, route: string, body?: unknown): Promise<T> {
    return this.request<T>(service, route, "DELETE", body);
  }

  private async send(service: Service, route: string, method: string, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.session.token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const url = `${this.session.target[service]}${route}`;
    try {
      const init: RequestInit = { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined };
      if (this.timeoutMs) init.signal = AbortSignal.timeout(this.timeoutMs);
      return await fetch(url, init);
    } catch (e) {
      if (this.timeoutMs && e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) throw new WordBombError("TIMEOUT", `${url.split("?")[0]} took over ${this.timeoutMs / 1000} seconds`);
      throw new WordBombError("HTTP", `could not reach ${url}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
