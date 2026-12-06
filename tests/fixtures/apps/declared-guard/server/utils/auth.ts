import type { H3Event } from "h3";

export async function requireAdmin(event: H3Event) {
  if (event.context.user?.role !== "admin") throw createError({ statusCode: 403 });
}

export async function requireMember(event: H3Event) {
  if (!event.context.user) throw createError({ statusCode: 401 });
}

export async function requireBilling(event: H3Event) {
  if (!event.context.user?.billing) throw createError({ statusCode: 403 });
}
