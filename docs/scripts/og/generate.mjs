// Run node docs/scripts/og/generate.mjs with Chromium (CHROME_PATH) and ImageMagick installed.
import { Resvg } from "@resvg/resvg-js";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  copyFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const docs = resolve(here, "../..");
const cache = join(docs, "node_modules/.cache/og");
const assets = join(docs, "public");
const outDir = join(assets, "og");

const FORMATS = [
  { name: "doctor-home", format: "og", width: 1200, height: 630 },
  { name: "readme-banner", format: "banner", width: 1600, height: 560 },
];

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const playwright = join(homedir(), ".cache/ms-playwright");
  if (existsSync(playwright)) {
    for (const dir of readdirSync(playwright)
      .filter((d) => d.startsWith("chromium-"))
      .sort()
      .reverse()) {
      const bin = join(playwright, dir, "chrome-linux64/chrome");
      if (existsSync(bin)) return bin;
    }
  }
  for (const bin of ["google-chrome", "chromium", "chromium-browser", "chrome"]) {
    try {
      return execFileSync("which", [bin], { encoding: "utf8" }).trim();
    } catch {}
  }
  throw new Error("No Chromium found. Set CHROME_PATH.");
}

async function writeFonts() {
  mkdirSync(cache, { recursive: true });
  const css = [];
  for (const [family, weights] of [
    ["Inter", "300..600"],
    ["JetBrains Mono", "400..700"],
  ]) {
    const file = `${family.replaceAll(" ", "")}.woff2`;
    if (!existsSync(join(cache, file))) {
      const api = `https://fonts.googleapis.com/css2?family=${family.replaceAll(" ", "+")}:wght@${weights}&display=swap`;
      const sheet = await (
        await fetch(api, {
          headers: {
            "user-agent":
              "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
          },
        })
      ).text();
      const latin = sheet.split("/* latin */")[1]?.split("}")[0];
      const url = latin?.match(/url\((\S+?)\)/)?.[1];
      if (!url) throw new Error(`No latin ${family} in the Google Fonts sheet`);
      const font = await fetch(url);
      if (!font.ok) throw new Error(`Could not fetch ${family}: ${font.status}`);
      writeFileSync(join(cache, file), Buffer.from(await font.arrayBuffer()));
    }
    css.push(
      `@font-face{font-family:'${family}';font-style:normal;font-weight:${weights.replace("..", " ")};src:url(${file}) format('woff2')}`,
    );
  }
  writeFileSync(join(cache, "fonts.css"), css.join("\n"));
}

function writeIcons() {
  const icon = join(assets, "doctor-icon.svg");
  copyFileSync(icon, join(cache, "doctor-icon.svg"));
  const svg = readFileSync(icon);
  const png = new Resvg(svg, { fitTo: { mode: "width", value: 144 } }).render().asPng();
  const favicon = join(assets, "favicon.png");
  execFileSync("magick", ["png:-", "-resize", "48x48", "-strip", favicon], { input: png });
  execFileSync("magick", [
    favicon,
    "-define",
    "icon:auto-resize=48,32,16",
    join(assets, "favicon.ico"),
  ]);
  execFileSync(
    "magick",
    [
      "png:-",
      "-gravity",
      "center",
      "-background",
      "#14141c",
      "-extent",
      "180x180",
      "-alpha",
      "remove",
      "-strip",
      join(assets, "doctor-icon.png"),
    ],
    { input: png },
  );
}

await writeFonts();
writeIcons();
copyFileSync(join(here, "template.html"), join(cache, "template.html"));

const chrome = findChrome();
const profile = mkdtempSync(join(tmpdir(), "og-chrome-"));
try {
  for (const { name, format, width, height } of FORMATS) {
    const raw = join(cache, `${name}.raw.png`);
    execFileSync(
      chrome,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`,
        "--force-device-scale-factor=2",
        "--virtual-time-budget=5000",
        `--screenshot=${raw}`,
        `${pathToFileURL(join(cache, "template.html")).href}?format=${format}`,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    const out = join(outDir, `${name}.png`);
    mkdirSync(outDir, { recursive: true });
    // Render at 2x, then Lanczos down to the published size for the social card; the banner stays at 2x.
    const size = format === "og" ? ["-filter", "Lanczos", "-resize", `${width}x${height}!`] : [];
    execFileSync("magick", [
      raw,
      ...size,
      "-strip",
      "-define",
      "png:compression-level=9",
      `PNG24:${out}`,
    ]);
    rmSync(raw);
    console.log(`wrote ${out}`);
  }
} finally {
  rmSync(profile, { recursive: true, force: true });
}
