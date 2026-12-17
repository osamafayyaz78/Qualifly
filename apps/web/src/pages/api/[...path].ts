import type { APIRoute } from "astro";
import { api } from "../../api/runtime";

export const prerender = false;

/** Every /api/* request is handled by the Hono app (Spec 00 §5.8). */
export const ALL: APIRoute = ({ request }) => api.fetch(request);
