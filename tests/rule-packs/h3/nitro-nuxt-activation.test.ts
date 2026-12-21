import { expect, test } from "vite-plus/test";
import { runViteDoctor, viteDoctorRulePacks } from "../../../src/doctor.ts";
import { createH3Fixtures } from "./fixture.ts";

const { nitroProject, nuxtProject } = createH3Fixtures("doctor-h3-activation-");

const redirectHandler = `import { sendRedirect } from "h3"
export default defineHandler((event) => sendRedirect(event, "/next"))
`;

test.each([
  ["nitro", nitroProject],
  ["nuxt", nuxtProject],
] as const)("%s projects get H3 rules from the H3 Rule Pack", async (framework, project) => {
  const root = project("2.0.0-rc.26", { "server/api/redirect.ts": redirectHandler });

  const packs = await viteDoctorRulePacks({ root });
  expect(packs.filter((pack) => pack.name === "vite-doctor/h3")).toHaveLength(1);

  const result = await runViteDoctor({ root, cache: false });
  expect(result.framework).toBe(framework);
  const redirects = result.diagnostics.filter((item) => item.file.endsWith("redirect.ts"));
  expect(redirects).toContainEqual(
    expect.objectContaining({ code: "H30002", ruleId: "h3/migration/prefer-redirect-response" }),
  );
  expect(redirects.map((item) => item.ruleId)).not.toContain("nitro/h3/prefer-redirect-response");
  expect(redirects.filter((item) => item.code === "H30002")).toHaveLength(1);
});
