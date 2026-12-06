export default defineEventHandler(async (event) => {
  if (getRequestURL(event).pathname.startsWith("/api/billing")) {
    await requireBilling(event);
  }
});
