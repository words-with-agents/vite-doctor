export default defineEventHandler(async (event) => {
  const body = await readBody(event);
  await requireAdmin(event);
  await useStorage("data").setItem(`invite:${body.email}`, body);
  return { ok: true };
});
