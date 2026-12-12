import { downloadHistory } from "../../shared/downloads.js";

export default defineCachedEventHandler(
  async () => {
    const { downloads } = await $fetch<{ downloads: { downloads: number }[] }>(
      "https://api.npmjs.org/downloads/range/last-year/vite-doctor",
      { timeout: 5000, retry: 0 },
    );
    const days = downloads.map((day) => day.downloads);
    return { week: downloadHistory(days, 7), month: downloadHistory(days, 30) };
  },
  { maxAge: 21600 },
);
