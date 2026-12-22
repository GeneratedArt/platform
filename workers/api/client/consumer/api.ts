// Consumer API client: every call carries credentials, JSON bodies only,
// no id, email or token ever written to a URL.
//
// API base: window.GA_API_BASE (REL-001 resolver, #106) when present,
// otherwise the layout's data-ga-api-base.

import { takeFirstSessionRead } from "../lib/sessionRead";

export interface ApiResult<T = Record<string, unknown>> {
  status: number;
  ok: boolean;
  data: T & { error?: string };
  headers: Headers;
}

declare global {
  interface Window {
    GA_API_BASE?: string;
  }
}

export function apiBase(): string {
  return ((typeof window !== "undefined" && window.GA_API_BASE) || document.body.dataset.gaApiBase || "").trim().replace(/\/$/, "");
}

export async function api<T = Record<string, unknown>>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<ApiResult<T>> {
  const init: RequestInit = { method, credentials: "include", headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(apiBase() + path, init);
  } catch {
    return { status: 0, ok: false, data: { error: "network" } as T & { error: string }, headers: new Headers() };
  }
  let data: unknown = {};
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) data = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: data as T & { error?: string }, headers: res.headers };
}

export interface SessionView {
  account: { id: string; kind: "guest" | "member" };
  session: { expires_at: number };
  has_email: boolean;
  email?: string;
}

export async function getSession(): Promise<SessionView | null> {
  // The first call on a page reuses the page-load read the header also uses (lib/sessionRead.ts):
  // one GET /v1/session on load. Later calls, and a read that failed in transport, ask afresh.
  const first = takeFirstSessionRead(apiBase());
  if (first) {
    const r = await first;
    if (r.status === 200 && r.body) return r.body as SessionView;
    if (r.status !== 0) return null;
  }
  const r = await api<SessionView>("GET", "/v1/session");
  return r.ok ? r.data : null;
}

// Small DOM helpers shared by the consumer pages.
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === "class") el.className = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

// Moves focus to a state heading (h1 tabindex=-1) after a state change.
export function focusHeading(root: ParentNode): void {
  const h1 = root.querySelector<HTMLElement>("h1");
  if (h1) {
    if (!h1.hasAttribute("tabindex")) h1.setAttribute("tabindex", "-1");
    h1.focus();
  }
}

export function announce(region: HTMLElement | null, text: string): void {
  if (!region) return;
  region.textContent = "";
  // A new text node after clearing makes screen readers re-announce.
  window.setTimeout(() => {
    region.textContent = text;
  }, 30);
}
