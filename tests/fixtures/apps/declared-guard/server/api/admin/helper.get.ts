export default defineEventHandler(async (event) => {
  const user = await requireAdminUser(event);
  return useStorage("data").getItem(`profile:${user.id}`);
});
