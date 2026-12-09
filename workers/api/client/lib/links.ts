/**
 * Canonical in-site URLs (REL-601, #95). Every route here is a real built
 * page that answers 200; the pretty paths (/@handle/, /galleries/{slug}/,
 * /briefs/{id}/, /p/{id}/) only resolve through 404.html, with a 404 status,
 * so they stay as fallbacks for old inbound links and are never emitted.
 */
const q = (v: string | number) => encodeURIComponent(String(v));

export const profileUrl = (handle: string): string => `/u/?handle=${q(handle)}`;
export const projectUrl = (id: string | number): string => `/p/?id=${q(id)}`;
export const studioUrl = (id: string | number): string => `/studio/?project=${q(id)}`;
export const mintUrl = (id: string | number): string => `/mint/?id=${q(id)}`;
export const galleryUrl = (slug: string): string => `/galleries/show/?slug=${q(slug)}`;
export const briefUrl = (id: string | number): string => `/briefs/show/?id=${q(id)}`;
export const galleryEditUrl = (slug: string): string => `/galleries/edit/?slug=${q(slug)}`;
