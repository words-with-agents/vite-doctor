import { requireAdmin as guard } from "../../utils/auth";

export default defineEventHandler(async (event) => {
  await guard(event);
  return useStorage("data").getItem("roles");
});
