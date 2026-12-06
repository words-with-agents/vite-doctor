export default defineEventHandler(async (event) => {
  if (getHeader(event, "authorization")?.startsWith("Bearer ")) {
    await requireOps(event);
  }
});
