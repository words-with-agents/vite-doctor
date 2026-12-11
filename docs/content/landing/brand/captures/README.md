# Hero captures

The terminal in `../hero.html` plays these, from a small shop app (Vite, Vue, Pinia, vue-router, Tailwind v4) with vite-doctor 0.4.0, paths rewritten to `~/app`.

- [`vite-build.txt`](../../../../fixtures/landing/vite-build.txt): `npx vite build` with the Doctor plugin at `maxChars: Infinity`, redirected to a file. 19 blockers, 84 errors, 162 warnings, 70 info.
- The `npx vite-doctor . --watch` session (22 reruns, 1.9 MB) is not committed. Its first report counts 19 blockers, 91 errors, 168 warnings and 70 info, 348 in all: PINIA0005 ×8 (the build prints ×1) and PINIA0006 ×6, which the build does not print. The hero brings those 13 in with that first summary, which is also when its counts appear.
