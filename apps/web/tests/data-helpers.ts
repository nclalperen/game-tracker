import type { Page } from "@playwright/test";

export type Stores = Record<string, Record<string, unknown>[]>;

/**
 * These helpers use the browser's own IndexedDB API and list the stores from the
 * database itself. A table added to the schema is therefore covered at once, and
 * a table missed by the app's code shows up as a failing test.
 */
export async function dumpStores(page: Page): Promise<Stores> {
  return page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const names = [...database.objectStoreNames];
      const transaction = database.transaction(names, "readonly");
      const entries = await Promise.all(
        names.map(
          (name) =>
            new Promise<[string, any[]]>((resolve, reject) => {
              const request = transaction.objectStore(name).getAll();
              request.onsuccess = () => resolve([name, request.result]);
              request.onerror = () => reject(request.error);
            }),
        ),
      );
      return Object.fromEntries(entries);
    } finally {
      database.close();
    }
  });
}

/** Playwright can't use the browser's save dialog, so make the app fall back to a download. */
export async function useDownloads(page: Page) {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, "showSaveFilePicker");
  });
}

/** Put one recognisable row in every store the database has. */
export async function fillEveryStore(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const details: Record<string, object> = {
      identities: { title: "Probe Quest", platform: "PC", mcGenres: ["RPG", "Çizgi"] },
      library: { identityId: "probe", memberId: "probe", status: "Playing", price: 12.5, priceTRY: 12.5, currencyCode: "EUR" },
      apiKeys: { value: "secret-probe-key" },
      members: { name: "Probe" },
      accounts: { label: "Probe", platform: "PC" },
      settings: { value: { nested: [1, null, "two"], on: false } },
      sessions: { identityId: "probe", startedAt: "2025-01-02T03:04:05.000Z", endedAt: "2025-01-02T04:04:05.000Z" },
    };
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("game-tracker");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const names = [...database.objectStoreNames];
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(names, "readwrite");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        for (const name of names) {
          const store = transaction.objectStore(name);
          const row: Record<string, unknown> = { probe: name, ...details[name] };
          if (!store.autoIncrement) {
            for (const key of [store.keyPath].flat() as string[]) {
              row[key] = key === "appid" || name === "rawgGames" ? 990001 : "probe";
            }
          }
          store.put(row);
        }
      });
      return names;
    } finally {
      database.close();
    }
  });
}

/** Rows as they come back from JSON, in a stable order, for comparing two dumps. */
export function comparable(stores: Stores): Stores {
  return Object.fromEntries(
    Object.entries(JSON.parse(JSON.stringify(stores)) as Stores).map(([name, rows]) => [
      name,
      rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    ]),
  );
}
