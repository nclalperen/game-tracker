import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { build, preview } from "vite";

// The other tests use the dev server, which loads files one by one. Only a real
// build shows whether the bundles can load each other.
test("the built app starts", async ({ page }) => {
  test.setTimeout(90_000);
  const outDir = await mkdtemp(join(tmpdir(), "game-tracker-build-"));
  try {
    await build({ logLevel: "error", build: { outDir, emptyOutDir: true } });
    const server = await preview({ build: { outDir }, preview: { port: 4173, strictPort: true } });
    try {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto("http://localhost:4173/");
      const menu = page.getByRole("link", { name: "Library" });
      await expect.poll(async () => errors.length > 0 || (await menu.isVisible())).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await new Promise((done) => server.httpServer.close(done));
    }
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
});
