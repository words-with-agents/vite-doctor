// @ts-expect-error Nuxt provides defineAppConfig as an app config macro.
export default defineAppConfig({
  docus: { locale: "en", assistant: false, colorMode: "dark" },
  header: {
    title: "Vite Doctor",
    logo: {
      light: "/doctor-icon.svg",
      dark: "/doctor-icon.svg",
      favicon: "/doctor-icon.svg",
      alt: "Vite Doctor",
    },
  },
  navigation: { sub: false },
  socials: {
    x: "https://x.com/_onmax",
  },
  github: {
    url: "https://github.com/words-with-agents/vite-doctor",
    branch: "main",
    rootDir: "docs",
  },
  assistant: { enabled: false, explainWithAi: false },
  toc: { title: "On This Page" },
  ui: {
    colors: { primary: "sky", secondary: "sky", neutral: "zinc" },
  },
});
