import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  return {
    define: {
      __ENABLE_BETA__: env.VITE_ENABLE_BETA === "true",
      __HAS_REGION__: !!env.VITE_REGION,
      __APP_CONFIG__: { region: env.VITE_REGION },
    },
  };
});
