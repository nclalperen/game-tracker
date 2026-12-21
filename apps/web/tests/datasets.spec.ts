import { expect, test, type Page } from "@playwright/test";

const lookUp = (page: Page) =>
  page.evaluate(async () => {
    const { lookupLocalHLTB } = (await import("/src/data/localDatasets.ts" as string)) as any;
    const { getMCEntry, loadMCIndex, mcKey } = (await import("/src/data/metacriticIndex.ts" as string)) as any;
    return {
      hours: await lookupLocalHLTB("Portal 2", "PC"),
      score: (await getMCEntry(mcKey("Portal 2", "PC")))?.score ?? null,
      indexed: Object.keys(await loadMCIndex()).length,
    };
  });

test("finds a game in the shipped data files", async ({ page, request }) => {
  const shipped = await request.get("/hookdata/hltb.index.json");
  test.skip(!shipped.headers()["content-type"]?.includes("json"), "this build ships without the data files");
  await page.goto("/");
  const found = await lookUp(page);
  expect(found.hours).toBeGreaterThan(0);
  expect(found.score).toBeGreaterThan(0);
});

for (const [answer, response] of Object.entries({
  "404": { status: 404, body: "" },
  "the start page": { status: 200, contentType: "text/html", body: "<!doctype html>" },
})) {
  test(`works without the data files when the server answers with ${answer}`, async ({ page }) => {
    await page.route("**/hookdata/*.json", (route) => route.fulfill(response));
    await page.goto("/");
    expect(await lookUp(page)).toEqual({ hours: null, score: null, indexed: 0 });
  });
}
