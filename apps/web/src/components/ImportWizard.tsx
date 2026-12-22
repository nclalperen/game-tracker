import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import Modal from "./Modal";
import {
  db,
  getImportWords,
  getPriceCurrency,
  getSetting,
  replaceSteamOwnedRows,
  replaceSteamRecentRows,
  saveImportWords,
  setSetting,
  upsertWishlist,
  withoutSteamAmounts,
  type EnrichStatus,
  type SteamOwnedRow,
  type SteamRecentRow,
  type WishlistItem,
} from "@/db";
import {
  useEnrichmentRunner,
  type EnrichRow,
  type RunnerSnapshot,
} from "@/state/enrichmentRunner";
import { openImportReview } from "@/state/importReview";
import { getSteamRegion, saveForRegion, setSteamRegion as saveSteamRegion } from "@/state/steamRegion";
import { isTauri } from "@/desktop/bridge";
import {
  ensureSteamId,
  getOwnedGames,
  getRecentlyPlayed,
  getSteamWishlist,
  scanSteamManifests,
  type SteamInstallInfo,
  type SteamRecentlyPlayed,
} from "@/desktop/steamBridge";
import {
  applyPicks,
  extractTitle,
  findSteamLink,
  mergeGames,
  normalizeCurrencyCode,
  normalizeStatus,
  NOT_SURE,
  parseAmount,
  readPrice,
  readPriceCurrency,
  rowsToEntities,
  type CsvTable,
  type FieldMap,
  type FileWord,
  type Games,
  type IncomingRow,
  type Identity,
  type LibraryItem,
  type MergedGames,
  type MergeOptions,
  type NotUnderstood,
  type UnclearReason,
  type Account,
  nanoid,
} from "@tracker/core";
import { NotUnderstoodValues, UntitledRows } from "@/components/ImportGaps";
import { ReadingChoice, ReadingNote, type Reading } from "@/components/ImportReading";
import ImportReviewTable from "@/components/ImportReviewTable";
import ImportWords, { earlierPicks } from "@/components/ImportWords";
import { CurrencySelect } from "@/components/settings/ui";
import { isBackupContent } from "@/utils/backup";
import { formatMoney } from "@/utils/currency";
import { readOwnGames } from "@/utils/seed";
import { describeSteamError } from "@/utils/steamErrors";
import { parseCsvWithWorker } from "@/workers/normalizeClient";
import {
  startWishlistSync,
  updateWishlistSync,
  finishWishlistSync,
} from "@/state/wishlistSync";

type Step = "source" | "map" | "review" | "enrich";

const STEPS: Step[] = ["source", "map", "review", "enrich"];
const STEP_LABELS: Record<Step, string> = {
  source: "Select source",
  map: "Map columns",
  review: "Review & import",
  enrich: "Enrich metadata",
};

const STEAM_ACCOUNT_ID = "steam";
const STEAM_ACCOUNT: Account = {
  id: STEAM_ACCOUNT_ID,
  label: "Steam",
  platform: "PC",
};

type ImportWizardProps = {
  open: boolean;
  onClose: () => void;
  onImported?: () => Promise<void> | void;
};

type PreviewBundle = {
  identities: Identity[];
  library: LibraryItem[];
  /** What the rows of the file without a title do hold. */
  untitled?: IncomingRow[];
  notUnderstood?: NotUnderstood[];
  /** The status and currency words of the file. */
  words?: FileWord[];
  /** Library rows from the lines of a plain list that had no link. */
  withoutLink?: string[];
  /** How the rows are joined with the games that are there already. */
  merge: MergeOptions;
};

/** What went wrong. The error of the Steam import has its own place, so that another one can stand next to it. */
type Message = string | { steam?: string; other?: string } | null;
const splitMessage = (message: Message): { steam?: string; other?: string } =>
  typeof message === "string" ? { other: message } : (message ?? {});

const NOT_LOADED =
  'Your Steam games were not loaded because you chose a file; press "Import from Steam" in the step "Select source" to fetch them again.';
const INTRO =
  "Import a CSV or JSON export of your library. The wizard will help map fields, review rows, and optionally enrich metadata in the background.";
/** Makes a box at least as high as the texts in its `data-room` and `data-intro`, so that they move nothing when they come. */
const ROOM =
  "grid before:invisible before:content-[attr(data-room)] before:[grid-area:1/1] after:invisible after:content-[attr(data-intro)] after:[grid-area:1/1]";
/** Narrower at the sides on a phone, so that a short Steam error takes two lines and fits in the room. */
const RED_BOX = "rounded-md border border-red-300 bg-red-50 px-2 py-2 sm:px-3";

const NO_WORDS: FileWord[] = [];
const NO_PICKS: ReadonlyMap<string, string> = new Map();

export default function ImportWizard({ open, onClose, onImported }: ImportWizardProps) {
  const [step, setStep] = useState<Step>("source");
  const [fileName, setFileName] = useState<string>("");
  const [rawRows, setRawRows] = useState<IncomingRow[]>([]);
  const [fieldMap, setFieldMap] = useState<FieldMap>({});
  const [isList, setIsList] = useState(false);
  /** The text of a CSV file, to read it again the other way. Null for JSON. */
  const [csvText, setCsvText] = useState<string | null>(null);
  /** The column choices of the reading that is not shown, once there are any. */
  const [otherFieldMap, setOtherFieldMap] = useState<FieldMap | null>(null);
  const [usualCurrency, setUsualCurrency] = useState<string | null>(null);
  /** Undefined until the user picks one. */
  const [chosenCurrency, setChosenCurrency] = useState<string | null | undefined>(undefined);
  const [preview, setPreview] = useState<PreviewBundle | null>(null);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  /** What the user picked for words of the file, by the key of the word. Kept until there is another file. */
  const [picks, setPicks] = useState(NO_PICKS);
  /** What was picked in earlier imports, read together with the library. */
  const [remembered, setRemembered] = useState(NO_PICKS);
  /** The library that the review is worked out from. Null until it is read. */
  const [ownGames, setOwnGames] = useState<Games | null>(null);
  const [useFileValues, setUseFileValues] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<Message>(null);
  const [pendingEnrichRows, setPendingEnrichRows] = useState<EnrichRow[]>([]);
  /** The last import: entries it added, and rows it left out. The other rows were there before. */
  const [outcome, setOutcome] = useState({ added: 0, notImported: 0 });
  const [autoStartEnrich, setAutoStartEnrich] = useState(true);
  /** Whether the look-up of `pendingEnrichRows` starts by itself: the tick of the import that brought them. */
  const [startPending, setStartPending] = useState(false);
  /** Whether the games of the last import joined a look-up that was unfinished. */
  const [joinedLookUp, setJoinedLookUp] = useState(false);
  const [steamId, setSteamId] = useState<string | null>(null);
  const [steamRegion, setSteamRegion] = useState("us");
  const [steamLanguage, setSteamLanguage] = useState("en");
  const [steamReady, setSteamReady] = useState(false);
  const [steamImporting, setSteamImporting] = useState(false);
  /** Steam answered after a file was chosen, and the file was kept. */
  const [steamNotLoaded, setSteamNotLoaded] = useState(false);
  /** Whether a file was read and waits for Steam's answer. Only counts while Steam is fetched. */
  const [fileWaits, setFileWaits] = useState(false);
  const [steamWishlistImporting, setSteamWishlistImporting] = useState(false);
  const [wishlistSummary, setWishlistSummary] = useState<{ count: number; titles: string[] } | null>(null);

  /**
   * The file that is being read. Only the last one that was asked for is shown. If Steam was asked for
   * after it, `steam` gives Steam's error, and the file is shown only if there is one.
   */
  const pendingRead = useRef<{ steam?: Promise<string | null> } | null>(null);
  /** The file that was loaded last, to tell when the same one is chosen again. */
  const lastFile = useRef({ name: "", text: "" });
  /** Whether a file was loaded since the last click on "Import from Steam". */
  const fileChosenLast = useRef(false);
  /** The rows that were given to the look-up last. */
  const startedRows = useRef<EnrichRow[] | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** The step in which the last click began, for the second click of a double click. */
  const clickedStep = useRef<Step | null>(null);

  const { snapshot, start, pause, resume, halt } = useEnrichmentRunner();

  const columns = useMemo(() => {
    const keys = new Set<string>();
    for (const row of rawRows) {
      Object.keys(row).forEach((key) => keys.add(key));
    }
    return Array.from(keys);
  }, [rawRows]);

  /** The columns that games get their Steam numbers from. */
  const steamColumns = useMemo(() => {
    const titled = rawRows.filter((row) => !fieldMap.title || extractTitle(String(row[fieldMap.title] ?? "")));
    return [...new Set(titled.flatMap((row) => findSteamLink(row)?.column ?? []))];
  }, [rawRows, fieldMap.title]);

  /** Undefined when there is no choice: for JSON, and for games from Steam, which have no rows. */
  const reading: Reading | undefined = csvText == null || !rawRows.length ? undefined : isList ? "list" : "table";

  // Once a file names currencies, a price without one is an exception: ask, don't assume.
  const namesCurrencies = useMemo(
    () => Boolean(fieldMap.currencyCode) || rawRows.some((row) => hasMarkedPrice(row, fieldMap)),
    [fieldMap, rawRows],
  );
  const priceCurrency = chosenCurrency !== undefined ? chosenCurrency : namesCurrencies ? null : usualCurrency;

  useEffect(() => {
    if (!open) {
      return;
    }
    setError(null);
    // An import that is under way goes on where it was.
    if (step === "map" || step === "review") return;
    if (snapshot.sessionId || (isTauri && pendingEnrichRows.length)) {
      setStep("enrich");
    } else if (!rawRows.length) {
      setStep("source");
    }
    // Only when the window opens: a look-up that starts or ends moves nobody, and neither do games from Steam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // The library can change while the window is closed, so each visit to the review reads it again.
  // A layout effect, so that the old state is not even drawn once.
  useLayoutEffect(() => {
    if (!open || step !== "review") return;
    let cancelled = false;
    const leaveReview = openImportReview();
    setOwnGames(null);
    Promise.all([readOwnGames(), getImportWords()]).then(
      ([games, earlierWords]) => {
        if (cancelled) return;
        setRemembered(earlierWords);
        setOwnGames(games);
      },
      (err) => {
        if (!cancelled) setError(err?.message || "Failed to read your library.");
      },
    );
    return () => {
      cancelled = true;
      leaveReview();
    };
  }, [open, step, preview]);

  // A button that is gone after its own click takes the focus with it. Keep it in the window.
  useEffect(() => {
    if (open && document.activeElement === document.body) contentRef.current?.focus({ preventScroll: true });
  });

  useEffect(() => {
    let cancelled = false;
    if (!open || !isTauri) {
      setSteamReady(false);
      return;
    }
    (async () => {
      try {
        const [storedId, region, storedLang] = await Promise.all([
          getSetting<string>("steam.myId"),
          getSteamRegion(),
          getSetting<string>("steam.lang"),
        ]);
        if (cancelled) return;
        setSteamId(storedId ?? null);
        const language = (storedLang || localStorage.getItem("steam_lang") || "en").toLowerCase();
        setSteamRegion(region);
        setSteamLanguage(language);
        setSteamReady(Boolean(storedId));
      } catch {
        if (!cancelled) {
          setSteamReady(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  const resetWizard = () => {
    pendingRead.current = null;
    fileChosenLast.current = false;
    setSteamNotLoaded(false);
    setFileWaits(false);
    setFileName("");
    setRawRows([]);
    setCsvText(null);
    setOtherFieldMap(null);
    setFieldMap({});
    setPicks(NO_PICKS);
    setPreview(null);
    // Imported games whose look-up was not started stay ready, and the next import's games join them.
    setStartPending(false);
    setAutoStartEnrich(true);
    setError(null);
    setStep("source");
  };

  const handleClose = () => {
    setSteamNotLoaded(false);
    onClose();
  };

  /** Shows a file as it was just read, with nothing left out. */
  const showRows = ({ rows, isList }: Pick<CsvTable, "rows" | "isList">, map = guessFieldMap(rows)) => {
    setRawRows(rows);
    setIsList(isList);
    setLeftOut(new Set());
    setPreview(null);
    setFieldMap(map);
    setStep("map");
    setError(null);
  };

  /** Goes back a step, without a message or a reading that belongs to the step before. */
  const goBack = (to: Step) => {
    pendingRead.current = null;
    setError(null);
    setStep(to);
  };

  const readAgainAs = async (as: Reading) => {
    pendingRead.current = null;
    if (csvText == null || as === reading) return;
    const read = (pendingRead.current = {});
    try {
      const table = await parseCsvWithWorker(csvText, as);
      if (pendingRead.current !== read) return;
      pendingRead.current = null;
      if (!table.rows.length) {
        setError(
          as === "table"
            ? "This file can't be read as a table. It has only one line, and that would be the column names."
            : "This file can't be read as a list. It has no line with a game.",
        );
        return;
      }
      setOtherFieldMap(fieldMap);
      showRows(table, otherFieldMap ?? undefined);
    } catch (err: any) {
      if (pendingRead.current !== read) return;
      pendingRead.current = null;
      setError(err?.message || "Failed to read file.");
    }
  };

  const handleFile = async (file: File) => {
    const read: { steam?: Promise<string | null> } = (pendingRead.current = {});
    setFileWaits(false);
    try {
      const text = await file.text();
      const isJson = file.name.endsWith(".json");
      let rows: IncomingRow[];
      let list = false;
      if (isJson) {
        const parsed = JSON.parse(text);
        if (isBackupContent(parsed)) {
          throw new Error("This is a Game Tracker backup. Restore it in Settings, under Keys and data.");
        }
        if (!Array.isArray(parsed)) {
          throw new Error("JSON import expects an array of rows.");
        }
        rows = parsed as IncomingRow[];
      } else {
        const parsed = await parseCsvWithWorker(text);
        rows = parsed.rows as IncomingRow[];
        list = parsed.isList;
      }
      if (!rows.length) {
        throw new Error("No rows detected in file.");
      }
      const currency = await getPriceCurrency();
      if (read.steam && pendingRead.current === read) setFileWaits(true);
      const steamError = await read.steam;
      if (pendingRead.current !== read) return;
      pendingRead.current = null;
      fileChosenLast.current = true;
      setUsualCurrency(currency);
      setChosenCurrency(undefined);
      setFileName(file.name);
      setCsvText(isJson ? null : text);
      setOtherFieldMap(null);
      if (file.name !== lastFile.current.name || text !== lastFile.current.text) setPicks(NO_PICKS);
      lastFile.current = { name: file.name, text };
      showRows({ rows, isList: list });
      setError(steamError ? { steam: steamError } : null);
    } catch (err: any) {
      if (pendingRead.current !== read) return;
      pendingRead.current = null;
      setError((now) => ({ ...splitMessage(now), other: err?.message || "Failed to read file." }));
    }
  };

  const handleSteamWishlistImport = useCallback(async () => {
    if (!isTauri) {
      setError("Steam wishlist import requires the desktop app.");
      return;
    }
    if (!steamId) {
      setError("Save your Steam ID in Settings before syncing the wishlist.");
      return;
    }
    setSteamWishlistImporting(true);
    setError(null);
    setWishlistSummary(null);
    try {
      startWishlistSync("Resolving Steam ID…");
      const { id: normalizedId, resolved } = await ensureSteamId(steamId);
      if (resolved || normalizedId !== steamId) {
        await setSetting("steam.myId", normalizedId);
        setSteamId(normalizedId);
      }
      setSteamReady(true);
      updateWishlistSync("Saving region preferences…");
      const region = (steamRegion || "us").toLowerCase();
      const language = (steamLanguage || "en").toLowerCase();
      await Promise.all([
        saveSteamRegion(region),
        setSetting("steam.lang", language),
      ]);
      localStorage.setItem("steam_lang", language);
      updateWishlistSync("Fetching Steam wishlist…");
      const wishlistRows = await getSteamWishlist(normalizedId, region, language);
      if (!wishlistRows.length) {
        setError("Steam wishlist is empty or private.");
        finishWishlistSync({ success: false, message: "Steam wishlist returned no items." });
        setSteamWishlistImporting(false);
        return;
      }
      updateWishlistSync("Saving items…", { current: 0, total: wishlistRows.length });
      const timestamp = new Date().toISOString();
      const items: WishlistItem[] = wishlistRows.map((row) => {
        return {
          appid: row.appId,
          title: row.title,
          addedAtISO: row.addedAtISO ?? null,
          priority: row.priority ?? null,
          notes: null,
          source: "steam",
          platform: null,
          currency: normalizeCurrencyCode(row.currency),
          initial: row.initial ?? null,
          final: row.final ?? null,
          discountPercent: row.discountPercent ?? null,
          saleEndISO: row.saleEndISO ?? null,
          lastFetchedISO: timestamp,
        };
      });
      const saved = await saveForRegion(region, () => upsertWishlist(items));
      // The region was changed during the sync: keep the games, but not the other region's prices.
      if (!saved) await upsertWishlist(items.map(withoutSteamAmounts));
      updateWishlistSync("Wishlist saved.", { current: items.length, total: items.length });
      setWishlistSummary({
        count: items.length,
        titles: items.slice(0, 3).map((item) => item.title),
      });
      finishWishlistSync({
        success: true,
        message: `Synced ${items.length} item${items.length === 1 ? "" : "s"}.`,
      });
    } catch (err) {
      const message = describeSteamError(err, "Steam wishlist import failed.");
      setError(message);
      finishWishlistSync({ success: false, message });
    } finally {
      setSteamWishlistImporting(false);
    }
  }, [steamId, steamRegion, steamLanguage]);

  const handleSteamImport = async () => {
    if (!isTauri) {
      setError("Steam import requires the desktop app.");
      return;
    }
    if (!steamId) {
      setError("Save your Steam ID in Settings before importing from Steam.");
      return;
    }
    // From here on Steam is what was chosen last. A file that is still being read waits for its answer.
    let steamError: string | null = null;
    const showSteamError = (message: string) => {
      steamError = message;
      setError((now) => ({ ...splitMessage(now), steam: message }));
    };
    let endWait = () => {};
    if (pendingRead.current) {
      pendingRead.current.steam = new Promise((resolve) => (endWait = () => resolve(steamError)));
    }
    fileChosenLast.current = false;
    setFileWaits(false);
    setSteamNotLoaded(false);
    setSteamImporting(true);
    setError(null);
    try {
      const { id: normalizedId, resolved } = await ensureSteamId(steamId);
      if (resolved || normalizedId !== steamId) {
        await setSetting("steam.myId", normalizedId);
        setSteamId(normalizedId);
      }
      setSteamReady(true);
      await db.accounts.put(STEAM_ACCOUNT);
      const [owned, installs, recentlyPlayed] = await Promise.all([
        getOwnedGames(normalizedId, true),
        scanSteamManifests().catch(() => [] as SteamInstallInfo[]),
        getRecentlyPlayed(normalizedId).catch(() => [] as SteamRecentlyPlayed[]),
      ]);
      if (!owned.length) {
        showSteamError("Steam did not return any owned games (library may be private).");
        return;
      }
      const timestamp = new Date().toISOString();
      const ownedRows: SteamOwnedRow[] = owned.map((game) => ({
        steamid: normalizedId,
        appid: game.appId,
        name: game.name,
        playtimeForeverMin: game.playtimeForeverMin,
        playtimeTwoWeeksMin: game.playtimeTwoWeeksMin ?? null,
        lastPlayedAt: game.lastPlayedAt ?? null,
        hasVisibleStats: game.hasVisibleStats,
        iconHash: game.iconHash ?? null,
        logoHash: game.logoHash ?? null,
        playtimeWindowsMin: game.playtimeWindowsMin ?? null,
        playtimeMacMin: game.playtimeMacMin ?? null,
        playtimeLinuxMin: game.playtimeLinuxMin ?? null,
        contentDescriptorIds: game.contentDescriptorIds ?? null,
        lastFetchedISO: timestamp,
      }));
      await replaceSteamOwnedRows(normalizedId, ownedRows);

      const recentRows: SteamRecentRow[] = recentlyPlayed.map((game) => ({
        steamid: normalizedId,
        appid: game.appId,
        name: game.name,
        playtimeTwoWeeksMin: game.playtimeTwoWeeksMin ?? null,
        playtimeForeverMin: game.playtimeForeverMin ?? null,
        lastPlayedAt: game.lastPlayedAt ?? null,
        iconHash: game.iconHash ?? null,
        logoHash: game.logoHash ?? null,
        lastFetchedISO: timestamp,
      }));
      if (recentRows.length) {
        await replaceSteamRecentRows(normalizedId, recentRows);
      }
      const installMap = new Map<number, SteamInstallInfo>();
      installs.forEach((install) => {
        if (install.appId) {
          installMap.set(install.appId, install);
        }
      });
      const games = owned.filter((game) => game.appId > 0);
      if (!games.length) {
        showSteamError("Steam library import produced no entries.");
        return;
      }
      const identities: Identity[] = games.map((game) => ({
        id: `steam-${game.appId}`,
        title: game.name.trim() || `Steam App ${game.appId}`,
        platform: "PC",
        appid: game.appId,
      }));
      const libraryItems: LibraryItem[] = games.map((game) => {
        const install = installMap.get(game.appId);
        return {
          id: nanoid(),
          identityId: `steam-${game.appId}`,
          status: "Owned",
          memberId: "everyone",
          accountId: STEAM_ACCOUNT_ID,
          services: ["Steam"],
          source: "steam",
          playtimeForeverMin: game.playtimeForeverMin,
          playtimeTwoWeeksMin: game.playtimeTwoWeeksMin ?? null,
          lastPlayedAtISO: game.lastPlayedAt ? new Date(game.lastPlayedAt * 1000).toISOString() : undefined,
          ...(install
            ? {
                installed: true,
                installPath: install.installPath ?? undefined,
                installDir: install.installDir ?? undefined,
                sizeOnDisk: install.sizeOnDisk ?? undefined,
              }
            : {}),
        };
      });
      await setSetting("steam.lastSyncAt", timestamp);
      const own = await readOwnGames();
      if (fileChosenLast.current || (pendingRead.current && !pendingRead.current.steam)) {
        setSteamNotLoaded(true);
        return;
      }
      pendingRead.current = null;
      setError(null);
      setOwnGames(own);
      setPreview({ identities, library: libraryItems, merge: { mode: "refresh", noMembers: true } });
      setLeftOut(new Set());
      setFileName("Steam owned games");
      setRawRows([]);
      setFieldMap({});
      setAutoStartEnrich(true);
      setStep("review");
    } catch (err: any) {
      showSteamError(describeSteamError(err, "Steam import failed."));
    } finally {
      endWait();
      setSteamImporting(false);
    }
  };

  const buildPreview = () => {
    // The file is being read the other way, and its columns are about to change.
    if (pendingRead.current) return;
    if (!rawRows.length) {
      setError("No rows loaded.");
      return;
    }
    if (!fieldMap.title) {
      setError("Map at least the Title column.");
      return;
    }
    try {
      const bundle = rowsToEntities(rawRows, fieldMap, isList);
      if (priceCurrency) {
        for (const item of bundle.library) {
          if (item.price != null) item.currencyCode ??= priceCurrency;
        }
      }
      if (!bundle.library.length) {
        setError("Import produced no library rows.");
        return;
      }
      setUseFileValues(false);
      // The same file gives its rows in the same order, but with new ids.
      const wasLeftOut = (index: number) => leftOut.has(preview?.library[index]?.id ?? "");
      setLeftOut(new Set(bundle.library.filter((_, index) => wasLeftOut(index)).map((item) => item.id)));
      setPreview({
        ...bundle,
        merge: {
          mode: "fill",
          noMembers: !fieldMap.memberId,
          statusUnknown: rowsWithoutStatus(rawRows, fieldMap, bundle.library),
        },
      });
      setStep("review");
      setError(null);
    } catch (err: any) {
      setError(err?.message || "Failed to build preview.");
    }
  };

  /**
   * Works the import out again from the library as it is now, and writes that, unless it differs from
   * `merged` in something the review shows. What a look-up has found in the meantime is kept that way.
   */
  const handleImport = async () => {
    if (!picked || !ownGames || !merged || importing || pendingRead.current) return;
    setImporting(true);
    setError(null);
    try {
      const { own, result, stopped } = await db.transaction("rw", db.identities, db.library, db.settings, async () => {
        const own = await readOwnGames();
        const result = mergePreview(picked, own, leftOut, useFileValues);
        const stopped = describeShown(result, own) !== describeShown(merged, ownGames);
        if (!stopped) {
          await db.identities.bulkPut(result.identities);
          await db.library.bulkPut(result.library);
          if (words.length) {
            await saveImportWords(
              new Map(
                words.map(({ key, reads }) => {
                  const meaning = meanings.get(key);
                  return [key, meaning === reads ? null : meaning ?? null];
                }),
              ),
            );
          }
        }
        return { own, result, stopped };
      });
      if (stopped) {
        setOwnGames(own);
        setImporting(false);
        setError(
          'Your library changed in the meantime, so nothing was imported. The review now shows the new state. Press "Import rows" again to import it.',
        );
        return;
      }
      const ids = new Set(result.library.map(({ id }) => id));
      // Without the desktop app no look-up can start, so there no games wait for one.
      const ready = isTauri ? pendingEnrichRows : [];
      setOutcome((before) => ({
        added: result.newEntries + (ready.length ? before.added : 0),
        notImported: result.notImported.length,
      }));
      const identityById = new Map(result.identities.map((identity) => [identity.id, identity]));
      setJoinedLookUp(false);
      setPendingEnrichRows([
        ...ready.filter(({ id }) => !ids.has(id)),
        ...result.library.map((item) => ({
          id: item.id,
          identityId: item.identityId,
          title: identityById.get(item.identityId)?.title ?? "Untitled",
          appid: identityById.get(item.identityId)?.appid,
        })),
      ]);
      setStartPending(autoStartEnrich);
      if (onImported) {
        await onImported();
      }
      setImporting(false);
      setStep("enrich");
    } catch (err: any) {
      setImporting(false);
      setError(err?.message || "Failed to persist imported data.");
    }
  };

  const handleStartEnrichment = useCallback(() => {
    if (!pendingEnrichRows.length) {
      setError("Nothing to enrich.");
      return;
    }
    // The auto start asks again when the look-up begins, before these rows are cleared below.
    if (startedRows.current === pendingEnrichRows) return;
    startedRows.current = pendingEnrichRows;
    setJoinedLookUp(Boolean(snapshot.sessionId));
    start(pendingEnrichRows);
    setPendingEnrichRows([]);
    setAutoStartEnrich(true);
  }, [pendingEnrichRows, snapshot.sessionId, start]);

  const words = preview?.words ?? NO_WORDS;
  const earlier = useMemo(() => earlierPicks(words, remembered), [words, remembered]);
  /** What the words mean where it isn't what the app reads. */
  const meanings = useMemo((): ReadonlyMap<string, string> => new Map([...earlier, ...picks]), [earlier, picks]);
  /** `preview` as if the picked words stood in the file. A new `preview` would make the review read the library again. */
  const picked = useMemo((): PreviewBundle | null => {
    if (!preview) return null;
    const { library, merge } = preview;
    const rows = { library, statusUnknown: merge.statusUnknown ?? new Set<string>() };
    const { library: pickedLibrary, statusUnknown } = applyPicks(rows, words, meanings, priceCurrency);
    // Those with an earlier choice first, also once it is changed, so that no line jumps.
    const isEarlier = ({ key }: FileWord) => Number(earlier.has(key));
    const ordered = [...words].sort((a, b) => isEarlier(b) - isEarlier(a));
    return { ...preview, words: ordered, library: pickedLibrary, merge: { ...merge, statusUnknown } };
  }, [preview, words, earlier, meanings, priceCurrency]);
  const pickWord = useCallback(
    (key: string, meaning: string) => {
      // What is being written is what was shown.
      if (!importing) setPicks((before) => new Map(before).set(key, meaning));
    },
    [importing],
  );
  const merged = useMemo(
    () => (step === "review" && picked && ownGames ? mergePreview(picked, ownGames, leftOut, useFileValues) : null),
    [step, picked, ownGames, leftOut, useFileValues],
  );
  const statusFromOtherRow = useMemo(
    () =>
      picked && ownGames && merged?.repeated.length &&
      words.some(({ key, field, reads }) => field === "status" && (meanings.get(key) ?? reads) === NOT_SURE)
        ? rowsWithStatusFromOther(picked, ownGames, leftOut, useFileValues)
        : new Set<string>(),
    [picked, words, meanings, ownGames, merged, leftOut, useFileValues],
  );

  /**
   * The first click of a double click can bring a new step, and the second one then hits whatever
   * stands there now. So buttons ignore the second one, and after a new step everything does.
   */
  const ignoreSecondClick = (event: MouseEvent<HTMLElement>) => {
    if (event.detail <= 1) {
      clickedStep.current = step;
    } else if (clickedStep.current !== step || (event.target as Element).closest("button")) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const stepIndex = STEPS.indexOf(step);
  const { steam: steamError, other: otherError } = splitMessage(error);
  const steamNews = steamNotLoaded || steamImporting;
  /** The first step has its room from the start: the intro stands there until there is something to say. */
  const room = { "data-room": NOT_LOADED, "data-intro": step === "source" ? INTRO : undefined };

  return (
    <Modal open={open} onClose={handleClose} title="Import Library">
      <div className="flex items-center gap-2 text-xs uppercase tracking-wide text-zinc-500">
        {STEPS.map((s, idx) => (
          <span
            key={s}
            className={idx === stepIndex ? "font-semibold text-zinc-900" : "opacity-70"}
          >
            {STEP_LABELS[s]}
            {idx < STEPS.length - 1 ? " \u00b7" : ""}
          </span>
        ))}
      </div>

      {(steamNews || (step === "source" && !steamError)) && (
        <div role="status" {...room} className={`mt-3 text-sm ${steamNews ? "text-zinc-700" : "text-zinc-600"} ${ROOM}`}>
          <p className="[grid-area:1/1]">
            {steamNotLoaded
              ? NOT_LOADED
              : !steamImporting
                ? INTRO
                : fileWaits
                  ? "Your file is read and waits for Steam's answer; it opens if Steam brings no games."
                  : otherError
                    ? "Your Steam library is still being fetched."
                    : "Fetching your Steam library..."}
          </p>
        </div>
      )}

      {error && (
        <div role="alert" className="mt-3 space-y-3 text-sm text-red-700">
          {steamError && (
            <div {...room} className={ROOM}>
              <div className={`flex items-center [grid-area:1/1] ${RED_BOX}`}>{steamError}</div>
            </div>
          )}{" "}
          {otherError && <div className={RED_BOX}>{otherError}</div>}
        </div>
      )}

      <div
        ref={contentRef}
        role="group"
        aria-label={STEP_LABELS[step]}
        tabIndex={-1}
        className="-mx-2 mt-4 max-h-[calc(100vh-11rem)] overflow-y-auto px-2"
        onClickCapture={ignoreSecondClick}
      >
        {step === "source" && (
          <SourceStep
            fileName={fileName}
            onReset={resetWizard}
            onFile={handleFile}
            onImportSteam={handleSteamImport}
            steamAvailable={steamReady}
            steamImporting={steamImporting}
            onImportSteamWishlist={handleSteamWishlistImport}
            steamWishlistAvailable={steamReady}
            steamWishlistImporting={steamWishlistImporting}
            wishlistSummary={wishlistSummary}
          />
        )}

        {step === "map" && (
          <MapStep
            columns={columns}
            steamColumns={steamColumns}
            reading={reading}
            onRead={readAgainAs}
            fieldMap={fieldMap}
            onChange={setFieldMap}
            hasPricesWithoutCurrency={rawRows.some((row) => isPriceWithoutCurrency(row, fieldMap))}
            namesCurrencies={namesCurrencies}
            priceCurrency={priceCurrency}
            onPriceCurrencyChange={setChosenCurrency}
            onBack={() => goBack("source")}
            onNext={buildPreview}
          />
        )}

        {step === "review" && !ownGames && !error ? (
          <p className="text-sm text-zinc-600">Reading your library...</p>
        ) : null}

        {step === "review" && picked && merged && (
          <ReviewStep
            preview={picked}
            merged={merged}
            picks={meanings}
            earlier={new Set([...earlier.keys()].filter((key) => !picks.has(key)))}
            onPick={pickWord}
            statusFromOtherRow={statusFromOtherRow}
            reading={reading}
            onRead={readAgainAs}
            priceCurrency={priceCurrency}
            useFileValues={useFileValues}
            onUseFileValuesChange={setUseFileValues}
            leftOut={leftOut}
            onLeftOutChange={setLeftOut}
            onBack={() => goBack(rawRows.length ? "map" : "source")}
            onImport={handleImport}
            importing={importing}
            lookUpRuns={Boolean(snapshot.sessionId) && !snapshot.paused}
            lookUpWaits={snapshot.waitsForReview}
            autoStart={autoStartEnrich}
            onAutoStartChange={setAutoStartEnrich}
          />
        )}

        {step === "enrich" && (
          <EnrichStep
            pendingRows={pendingEnrichRows}
            outcome={outcome}
            autoStart={startPending}
            joinedLookUp={joinedLookUp}
            onStart={handleStartEnrichment}
            onClose={handleClose}
            onReset={resetWizard}
            snapshot={snapshot}
            pause={pause}
            resume={resume}
            halt={halt}
          />
        )}
      </div>
    </Modal>
  );
}

function SourceStep({
  fileName,
  onFile,
  onReset,
  onImportSteam,
  steamAvailable,
  steamImporting,
  onImportSteamWishlist,
  steamWishlistAvailable,
  steamWishlistImporting,
  wishlistSummary,
}: {
  fileName: string;
  onFile: (file: File) => void;
  onReset: () => void;
  onImportSteam: () => void;
  steamAvailable: boolean;
  steamImporting: boolean;
  onImportSteamWishlist: () => void;
  steamWishlistAvailable: boolean;
  steamWishlistImporting: boolean;
  wishlistSummary: { count: number; titles: string[] } | null;
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-700">Steam library (desktop)</h3>
            <p className="text-xs text-zinc-500">
              {steamAvailable
                ? "Fetch owned games from your Steam account."
                : "Save your Steam ID in Settings to enable this option."}
            </p>
          </div>
          <button
            type="button"
            className={`btn ${
              !steamAvailable && !steamImporting ? "cursor-not-allowed opacity-60" : ""
            }`}
            onClick={onImportSteam}
            disabled={steamImporting}
            aria-disabled={!steamAvailable && !steamImporting}
            title={
              steamAvailable
                ? "Fetch owned games from Steam"
                : "Configure Steam in Settings (desktop feature)"
            }
          >
            {steamImporting ? "Fetching..." : "Import from Steam"}
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-700">Steam wishlist (desktop)</h3>
            <p className="text-xs text-zinc-500">
              {steamWishlistAvailable
                ? "Sync the latest wishlist entries from your Steam profile."
                : "Save your Steam ID in Settings to enable this option."}
            </p>
            {wishlistSummary && (
              <p className="text-xs text-emerald-600">
                Synced {wishlistSummary.count} items
                {wishlistSummary.titles.length ? ` — ${wishlistSummary.titles.join(", ")}` : ""}.
              </p>
            )}
          </div>
          <button
            type="button"
            className={`btn ${
              !steamWishlistAvailable && !steamWishlistImporting ? "cursor-not-allowed opacity-60" : ""
            }`}
            onClick={onImportSteamWishlist}
            disabled={steamWishlistImporting}
            aria-disabled={!steamWishlistAvailable && !steamWishlistImporting}
            title={
              steamWishlistAvailable
                ? "Fetch current Steam wishlist"
                : "Configure Steam in Settings (desktop feature)"
            }
          >
            {steamWishlistImporting ? "Syncing..." : "Sync wishlist"}
          </button>
        </div>
      </div>

      <label className="relative flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-zinc-300 bg-zinc-50 px-6 py-8 text-center hover:border-zinc-400 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-emerald-500">
        <span className="text-sm font-medium text-zinc-700">
          {fileName ? "Replace file" : "Select a file"}
        </span>
        <span className="text-xs text-zinc-500">CSV (.csv) or JSON (.json)</span>
        <input
          type="file"
          accept=".csv,.json"
          className="sr-only"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onFile(file);
            event.target.value = "";
          }}
        />
      </label>

      {fileName && (
        <div className="flex items-center justify-between rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm">
          <span className="truncate">{fileName}</span>
          <button type="button" className="btn-ghost" onClick={onReset}>
            Reset
          </button>
        </div>
      )}
    </div>
  );
}

function MapStep({
  columns,
  steamColumns,
  reading,
  onRead,
  fieldMap,
  onChange,
  hasPricesWithoutCurrency,
  namesCurrencies,
  priceCurrency,
  onPriceCurrencyChange,
  onBack,
  onNext,
}: {
  columns: string[];
  /** Columns whose Steam links are used, whether or not they are matched with a field. */
  steamColumns: string[];
  /** How the file was read, if it can be read in two ways. */
  reading?: Reading;
  onRead: (reading: Reading) => void;
  fieldMap: FieldMap;
  onChange: (map: FieldMap) => void;
  hasPricesWithoutCurrency: boolean;
  namesCurrencies: boolean;
  priceCurrency: string | null;
  onPriceCurrencyChange: (code: string | null) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const fields: Array<{ key: keyof FieldMap; label: string; required?: boolean }> = [
    { key: "title", label: "Title", required: true },
    { key: "platform", label: "Platform" },
    { key: "status", label: "Status" },
    { key: "memberId", label: "Member" },
    { key: "accountId", label: "Account / Store" },
    { key: "price", label: "Price" },
    { key: "currencyCode", label: "Currency" },
    { key: "acquiredAt", label: "Acquired at" },
    { key: "playedHours", label: "Hours played" },
    { key: "ocScore", label: "OpenCritic score" },
    { key: "ttbMedianMainH", label: "HowLongToBeat main (hrs)" },
    { key: "services", label: "Tags / Services" },
  ];

  const used = new Set(Object.values(fieldMap));
  const ignored = columns.filter((column) => !used.has(column) && !steamColumns.includes(column));

  const handleSelect = (key: keyof FieldMap, value: string) => {
    onChange({
      ...fieldMap,
      [key]: value || undefined,
    });
  };

  const buttons = (
    <div className="flex justify-between pt-2">
      <button type="button" className="btn-ghost" onClick={onBack}>
        Back
      </button>
      <button type="button" className="btn" onClick={onNext}>
        Continue
      </button>
    </div>
  );
  const choice = reading ? <ReadingChoice reading={reading} onRead={onRead} /> : null;

  // A list has nothing to match.
  if (reading === "list") {
    return (
      <div className="space-y-4">
        {choice}
        {buttons}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {choice}
      <p className="text-sm text-zinc-600">
        Match the columns from your file to Game Tracker fields. Required fields are marked.
      </p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {fields.map((field) => (
          <label key={field.key} className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-zinc-700">
              {field.label}
              {field.required ? " *" : ""}
            </span>
            <select
              className="select"
              value={fieldMap[field.key] ?? ""}
              onChange={(event) => handleSelect(field.key, event.target.value)}
            >
              <option value="">-- Ignore --</option>
              {columns.map((col) => (
                <option key={col} value={col}>
                  {col}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      {ignored.length ? (
        <p className="text-sm text-zinc-600">
          <strong>Not imported:</strong> {ignored.join(", ")}
        </p>
      ) : null}

      {steamColumns.length ? (
        <p className="text-sm text-zinc-600">
          <strong>Steam numbers</strong> come from the links in: {steamColumns.join(", ")}
        </p>
      ) : null}

      {hasPricesWithoutCurrency ? (
        <div className="space-y-1 border-t border-zinc-200 pt-4">
          <CurrencySelect
            label={namesCurrencies ? "Prices with no currency of their own are in" : "Prices in this file are in"}
            value={priceCurrency}
            placeholder="Not sure"
            onChange={onPriceCurrencyChange}
          />
          <p className="text-sm text-zinc-600">
            Amounts are kept as they are. If you are not sure, you can set the currency later in Settings.
          </p>
        </div>
      ) : null}

      {buttons}
    </div>
  );
}

function ReviewStep({
  preview,
  merged,
  picks,
  earlier,
  onPick,
  statusFromOtherRow,
  reading,
  onRead,
  priceCurrency,
  useFileValues,
  onUseFileValuesChange,
  leftOut,
  onLeftOutChange,
  onBack,
  onImport,
  importing,
  lookUpRuns,
  lookUpWaits,
  autoStart,
  onAutoStartChange,
}: {
  /** With the picks applied. */
  preview: PreviewBundle;
  /** What the import will do to the library. */
  merged: MergedGames;
  picks: ReadonlyMap<string, string>;
  /** Keys of the words that are set as in an earlier import, and not changed since. */
  earlier: ReadonlySet<string>;
  onPick: (key: string, meaning: string) => void;
  /** Ids of rows whose status was not understood, but whose new game gets one from another row. */
  statusFromOtherRow: ReadonlySet<string>;
  /** How the file was read, if it can be read in two ways. */
  reading?: Reading;
  onRead: (reading: Reading) => void;
  priceCurrency: string | null;
  useFileValues: boolean;
  onUseFileValuesChange: (value: boolean) => void;
  /** Ids of the library rows that will not be imported. */
  leftOut: ReadonlySet<string>;
  onLeftOutChange: (ids: ReadonlySet<string>) => void;
  onBack: () => void;
  onImport: () => void;
  importing: boolean;
  lookUpRuns: boolean;
  /** Whether the look-up of earlier games does nothing until the review is left. */
  lookUpWaits: boolean;
  autoStart: boolean;
  onAutoStartChange: (value: boolean) => void;
}) {
  /** Whether there is room for the sentence about the look-up. Kept, so that nothing moves when it comes or goes. */
  const [hasRoom] = useState(lookUpRuns);
  const unclear = new Set(merged.notImported.map((row) => row.id));
  const library = preview.library.filter((item) => !leftOut.has(item.id) && !unclear.has(item.id));
  const identityById = new Map(preview.identities.map((i) => [i.id, i] as const));
  const untitled = preview.untitled ?? [];
  const withoutLink = new Set(preview.withoutLink);
  const unsure = preview.library.filter((item) => withoutLink.has(item.id));

  const toggle = (id: string) => {
    const next = new Set(leftOut);
    if (!next.delete(id)) next.add(id);
    onLeftOutChange(next);
  };

  return (
    <div className="space-y-4">
      {hasRoom ? (
        <p role="status" className="text-sm text-zinc-600">
          <span className={lookUpWaits ? "" : "invisible"}>
            The look-up of your earlier games waits until you leave this review. Then it goes on by itself.
          </span>
        </p>
      ) : null}
      {reading ? <ReadingNote reading={reading} onRead={onRead} disabled={importing} /> : null}

      <p className="text-sm text-zinc-600">
        {countOf(library.length, "row")} with {countOf(merged.newGames + merged.knownGames, "game")} detected.
        {untitled.length
          ? ` ${untitled.length} ${untitled.length === 1 ? "row has" : "rows have"} no game title and will be left out.`
          : ""}
      </p>
      <UntitledRows rows={untitled} isList={reading === "list"} />
      <NotUnderstoodValues values={preview.notUnderstood ?? []} />
      <ImportWords
        words={preview.words ?? NO_WORDS}
        picks={picks}
        earlier={earlier}
        onPick={onPick}
        priceCurrency={priceCurrency}
        statusFromOtherRow={statusFromOtherRow}
        keepsOwn={merged.knownGames > 0 && !useFileValues}
      />

      <div className="space-y-2 text-sm">
        <p>
          <strong>{describeMerge(merged)}</strong>
        </p>
        {merged.notImported.length ? (
          <div>
            <p>
              {merged.notImported.length === 1
                ? "1 row is not imported, because it fits more than one game or entry:"
                : `${merged.notImported.length} rows are not imported, because each fits more than one game or entry:`}
            </p>
            <ul aria-label="Rows not imported" className="max-h-32 list-disc overflow-auto pl-5">
              {merged.notImported.map(({ id, title, reason }) => (
                <li key={id}>
                  {title}: {UNCLEAR[reason].why}
                </li>
              ))}
            </ul>
            <p className="text-zinc-600">
              {(Object.keys(UNCLEAR) as UnclearReason[])
                .filter((reason) => merged.notImported.some((row) => row.reason === reason))
                .map((reason) => UNCLEAR[reason].help)
                .join(" ")}
            </p>
          </div>
        ) : null}
        {merged.withoutNumber.length ? (
          <div>
            <p>
              {merged.withoutNumber.length === 1
                ? "1 of your games stays as it is, without a Steam number, because other games have the same title:"
                : `${merged.withoutNumber.length} of your games stay as they are, without a Steam number, because other games have the same titles:`}
            </p>
            <ul aria-label="Games without a Steam number" className="max-h-32 list-disc overflow-auto pl-5">
              {merged.withoutNumber.map((title, index) => (
                <li key={index}>{title}</li>
              ))}
            </ul>
            <p className="text-zinc-600">
              If yours is one of the games in this import, enter its "Steam app ID" in the game's editor before you import.
            </p>
          </div>
        ) : null}
        {merged.repeated.length ? (
          <div>
            <p>
              {merged.repeated.length === 1
                ? "1 row repeats a game of this import and will be joined with it:"
                : `${merged.repeated.length} rows repeat games of this import and will be joined with them:`}
            </p>
            <ul aria-label="Joined rows" className="max-h-32 list-disc overflow-auto pl-5">
              {merged.repeated.map((title, index) => (
                <li key={index}>{title}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {merged.otherTitles.length ? (
          <ul aria-label="Same Steam number, other title" className="max-h-32 list-disc overflow-auto pl-5">
            {merged.otherTitles.map(({ title, takenAs }) => (
              <li key={`${title}\n${takenAs}`}>
                {title} is taken as {takenAs}, same Steam number.
              </li>
            ))}
          </ul>
        ) : null}
        {!merged.knownGames && !merged.notImported.length ? null : preview.merge.mode === "refresh" ? (
          <p className="text-zinc-600">Games you have keep their title, price and status. Steam updates the hours played.</p>
        ) : (
          <div>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={useFileValues}
                onChange={(event) => onUseFileValuesChange(event.target.checked)}
              />
              Use the file's values for games I already have
            </label>
            <p className="text-zinc-600">
              {useFileValues
                ? "What the file says replaces what you have, titles included."
                : "What you have stays. Only empty fields are filled from the file."}
            </p>
          </div>
        )}
      </div>

      {unsure.length ? (
        <fieldset className="space-y-1 text-sm">
          <legend className="text-zinc-600">
            {unsure.length === 1 ? "This line has" : `These ${unsure.length} lines have`} no link. Untick what is not a game.
          </legend>
          <div className="max-h-40 space-y-1 overflow-auto">
            {unsure.map((item) => (
              <label key={item.id} className="flex items-center gap-2">
                <input type="checkbox" checked={!leftOut.has(item.id)} onChange={() => toggle(item.id)} />
                {identityById.get(item.identityId)?.title}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      {merged.library.length ? (
        <div className="space-y-1 text-sm">
          <p className="text-zinc-600">
            {merged.library.length === 1
              ? "This is how the entry will be in your library:"
              : `This is how the ${merged.library.length} entries will be in your library:`}
          </p>
          <ImportReviewTable games={merged} />
        </div>
      ) : null}

      <label className="flex items-center gap-2 text-sm text-zinc-600">
        <input
          type="checkbox"
          checked={autoStart}
          onChange={(event) => onAutoStartChange(event.target.checked)}
        />
        Start desktop enrichment after import
      </label>

      <div className="flex justify-between pt-2">
        <button type="button" className="btn-ghost" onClick={onBack} disabled={importing}>
          Back
        </button>
        {/* Not disabled while importing, as that would take the focus away. */}
        <button
          type="button"
          className="btn"
          onClick={onImport}
          disabled={!(library.length + unclear.size)}
          aria-disabled={importing || undefined}
        >
          {importing ? "Importing..." : "Import rows"}
        </button>
      </div>
    </div>
  );
}

function EnrichStep({
  pendingRows,
  outcome,
  autoStart,
  joinedLookUp,
  onStart,
  onClose,
  onReset,
  snapshot,
  pause,
  resume,
  halt,
}: {
  pendingRows: EnrichRow[];
  outcome: { added: number; notImported: number };
  autoStart: boolean;
  joinedLookUp: boolean;
  onStart: () => void;
  onClose: () => void;
  onReset: () => void;
  snapshot: RunnerSnapshot;
  pause: () => void;
  resume: () => void;
  halt: () => void;
}) {
  const hasSession = Boolean(snapshot.sessionId);
  const rowsQueued = snapshot.queue.length;
  const rowsRemaining = snapshot.queue.filter(
    (row) => row.status === "pending" || row.status === "paused" || row.status === "fetching",
  ).length;
  const readyToStart = pendingRows.length > 0;
  const sessionActive = Boolean(snapshot.sessionId && !snapshot.finished);

  useEffect(() => {
    if (autoStart && pendingRows.length && isTauri) {
      onStart();
    }
  }, [autoStart, pendingRows.length, onStart]);

  const handleHalt = () => {
    halt();
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("gt:hide-enrichment"));
    }
    onClose();
  };

  return (
    <div className="space-y-4">
      <section className="space-y-2">
        <header className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-800">Desktop enrichment</h3>
          {!isTauri && (
            <span className="rounded-full border border-amber-300 bg-amber-50 px-2 py-1 text-xs text-amber-700">
              Desktop-only
            </span>
          )}
        </header>
        {pendingRows.length > 0 && (
          <p className="text-sm text-zinc-600">
            {describeImported(pendingRows.length, outcome.added)}
          </p>
        )}
        {outcome.notImported > 0 && (
          <p className="text-sm text-zinc-600">
            {outcome.notImported === 1
              ? "1 row was not imported, because it fits more than one game or entry."
              : `${outcome.notImported} rows were not imported, because each fits more than one game or entry.`}
          </p>
        )}
        {hasSession && (
          <p className="text-sm text-zinc-600">
            {rowsRemaining} of {rowsQueued} rows remaining. Manage the background runner here or hide the wizard.
          </p>
        )}
        {hasSession && snapshot.halted && (
          <p className="text-xs text-amber-600">
            Session halted. Resume here or from Settings when you are ready to finish.
          </p>
        )}
        {hasSession && snapshot.paused && joinedLookUp && (
          <p className="text-sm text-zinc-600">
            The games of your last import wait with the others until you press "Resume".
          </p>
        )}
        {!hasSession && !pendingRows.length && (
          <p className="text-sm text-zinc-600">
            No queued rows. You can close the wizard or start a new import.
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn"
            onClick={onStart}
            disabled={!readyToStart || !isTauri}
            title={isTauri ? "Start enrichment" : "Requires desktop build"}
          >
            Start enrichment
          </button>
          {hasSession && (
            <>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => (snapshot.paused ? resume() : pause())}
                aria-pressed={snapshot.paused}
              >
                {snapshot.paused ? "Resume" : "Pause"}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={handleHalt}
                title="Halt enrichment and resume later from Settings"
              >
                Halt
              </button>
            </>
          )}
          <button type="button" className="btn-ghost" onClick={onClose}>
            Hide &amp; continue
          </button>
        </div>
      </section>

      <section className="space-y-2">
        <header className="flex items-center justify-between text-sm font-semibold text-zinc-800">
          <span>Progress</span>
          <span className="text-xs font-normal text-zinc-500">
            {snapshot.completedCount} / {snapshot.totalRows}
          </span>
        </header>
        {snapshot.queue.length === 0 ? (
          <div className="rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-600">
            No enrichment session active.
          </div>
        ) : (
          <div className="max-h-52 overflow-auto rounded-md border border-zinc-200">
            <table className="table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Status</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.queue.map((row) => (
                  <tr key={row.id}>
                    <td>{row.title}</td>
                    <td>
                      <StatusChip status={row.status} />
                    </td>
                    <td className="text-xs text-zinc-500">
                      {row.message ?? "\u2014"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-2">
        <header className="text-sm font-semibold text-zinc-800">Latest items</header>
        {snapshot.recent.length === 0 ? (
          <p className="text-sm text-zinc-600">No items enriched yet.</p>
        ) : (
          <ul className="space-y-1" aria-live="polite">
            {snapshot.recent.map((item) => (
              <li
                key={`${item.id}-${item.finishedAt}`}
                className="flex items-center justify-between rounded-md border border-zinc-200 bg-white px-3 py-2 text-sm"
              >
                <span className="truncate">{item.title}</span>
                <span className="text-xs text-zinc-500">
                  {(() => {
                    const parts: string[] = [];
                    if (item.currencyCode && item.price != null) {
                      parts.push(formatMoney(item.price, item.currencyCode));
                    }
                    if (item.ttb != null) {
                      const ttbSourceLabel = (() => {
                        switch (item.ttbSource) {
                          case "hltb":
                          case "hltb-cache":
                          case "hltb-local":
                          case "html":
                            return "HLTB";
                          case "igdb":
                            return "IGDB";
                          case "rawg":
                            return "RAWG";
                          case "manual":
                            return "Manual";
                          default:
                            return undefined;
                        }
                      })();
                      parts.push(`${ttbSourceLabel ? `TTB (${ttbSourceLabel})` : "TTB"} ${item.ttb}h`);
                    }
                    if (item.mcScore != null) {
                      parts.push(`MC ${item.mcScore}`);
                    } else if (item.ocScore != null) {
                      const scoreLabel =
                        item.criticScoreSource === "rawg" ? "RAWG" : "OC";
                      parts.push(`${scoreLabel} ${item.ocScore}`);
                    }
                    return parts.length ? parts.join(" \u00b7 ") : "\u2014";
                  })()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex justify-between border-t border-zinc-200 pt-3">
        <button
          type="button"
          className="btn-ghost"
          onClick={onReset}
          title={
            pendingRows.length && isTauri
              ? "Start a new import. The games that are ready for enrichment stay ready."
              : sessionActive
              ? "Start a new import. The look-up stays as it is."
              : "Reset the wizard to start a fresh import."
          }
        >
          Start over
        </button>
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={sessionActive}
          title={
            sessionActive
              ? "Runner active in background. Use Hide to continue browsing."
              : "Close wizard"
          }
        >
          Done
        </button>
      </div>
    </div>
  );
}

function StatusChip({ status }: { status: EnrichStatus }) {
  const label = statusLabel(status);
  return (
    <span
      className={`enrich-chip enrich-chip--${status}`}
      aria-label={label}
      role="status"
    >
      {label}
    </span>
  );
}

function statusLabel(status: EnrichStatus) {
  switch (status) {
    case "pending":
      return "Pending";
    case "fetching":
      return "Fetching";
    case "paused":
      return "Paused";
    case "done":
      return "Done";
    case "skipped":
      return "Skipped";
    case "error":
      return "Error";
    default:
      return status;
  }
}

function mergePreview(
  preview: PreviewBundle,
  own: Games,
  leftOut: ReadonlySet<string>,
  useFileValues: boolean,
): MergedGames {
  const library = preview.library.filter((item) => !leftOut.has(item.id));
  const { merge } = preview;
  return mergeGames(
    own,
    { identities: preview.identities, library },
    { ...merge, mode: merge.mode === "fill" && useFileValues ? "replace" : merge.mode },
  );
}

/**
 * What the review shows of a result, as text, to compare two. `own` is the library that the result was
 * worked out from. A game that is new there can get another id each time, so such ids are left out.
 * Fields that the review doesn't show, such as hours to beat and scores, are left out too.
 */
function describeShown(result: MergedGames, own: Games): string {
  const known = new Set(own.library.map(({ identityId }) => identityId));
  const places = new Map(result.identities.map(({ id }, index) => [id, index]));
  const { identities, library, newGames, knownGames, addedEntries, repeated, otherTitles, notImported, withoutNumber } = result;
  return JSON.stringify([
    identities.map(({ id, title, platform }) => [known.has(id) ? id : null, title, platform]),
    library.map(({ id, identityId, status, memberId, price, currencyCode, playtimeForeverMin }) => [
      id,
      places.get(identityId),
      status,
      memberId,
      price,
      currencyCode,
      playtimeForeverMin,
    ]),
    [newGames, knownGames, addedEntries, repeated, otherTitles, notImported, withoutNumber],
  ]);
}

/** The rows whose status was not understood, and whose new game gets one from another row of the file. */
function rowsWithStatusFromOther(
  preview: PreviewBundle,
  own: Games,
  leftOut: ReadonlySet<string>,
  useFileValues: boolean,
): Set<string> {
  // The merge doesn't tell which rows went into an entry, so let each leave a mark there. Nothing of this is saved.
  const MARK = "row ";
  const rowIds = new Set(preview.library.map(({ id }) => id));
  const marked = { ...preview, library: preview.library.map((item) => ({ ...item, [MARK + item.id]: true })) };
  const isUnknown = (id: string) => preview.merge.statusUnknown?.has(id) ?? false;
  const found = new Set<string>();
  for (const entry of mergePreview(marked, own, leftOut, useFileValues).library) {
    // A new entry has the id of one of its rows.
    if (!rowIds.has(entry.id)) continue;
    const ids = Object.keys(entry).flatMap((key) => (key.startsWith(MARK) ? key.slice(MARK.length) : []));
    if (!ids.every(isUnknown)) ids.filter(isUnknown).forEach((id) => found.add(id));
  }
  return found;
}

/** Why a row is not imported, and what helps. */
const UNCLEAR: Record<UnclearReason, { why: string; help: string }> = {
  numbers: {
    why: "several games have this title, and the row has no Steam link.",
    help: "A Steam link in the file tells games of one title apart.",
  },
  stores: {
    why: "it is there for several stores, and the row names none.",
    help: "A store in the file shows which entry is meant.",
  },
  copies: {
    why: "you have it more than once, and the row fits more than one of them.",
    help: "Delete the copy you don't need, or enter the \"Steam app ID\" of one in the game's editor and put a Steam link in the file.",
  },
};

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function describeImported(rows: number, added: number): string {
  const ready = `${rows === 1 ? "is" : "are"} ready for enrichment.`;
  if (added === rows) return `${countOf(rows, "newly imported row")} ${ready}`;
  const news = added ? `${countOf(added, "row")} ${added === 1 ? "was" : "were"} added.` : "Nothing new was added.";
  return `${news} ${countOf(rows, "row")} ${ready}`;
}

function describeMerge({ newGames, knownGames, addedEntries }: MergedGames): string {
  const news = `${newGames} ${newGames === 1 ? "game is" : "games are"} new`;
  if (!knownGames) return `${news}.`;
  const added = addedEntries
    ? ` ${addedEntries} more ${addedEntries === 1 ? "entry is" : "entries are"} added to them, for another store or member.`
    : "";
  return `${news}, and you already have ${knownGames}.${added}`;
}

/** The rows that got the usual status because the file names none that is known. */
function rowsWithoutStatus(rows: IncomingRow[], map: FieldMap, library: LibraryItem[]): Set<string> {
  const text = (row: IncomingRow, column?: string) => (column ? String(row[column] ?? "").trim() : "");
  // Rows without a title are left out of the library, and the others keep their order.
  const titled = rows.filter((row) => extractTitle(text(row, map.title)));
  return new Set(
    library.filter((_item, index) => !normalizeStatus(text(titled[index] ?? {}, map.status))).map((item) => item.id),
  );
}

/** A "free" or "gift" needs no currency. */
function isPriceWithoutCurrency(row: IncomingRow, map: FieldMap): boolean {
  const paid = map.price ? readPrice(row[map.price]) : undefined;
  if (!paid || paid.isFree) return false;
  return !readPriceCurrency(row, map);
}

/** True for "$5", "20 TL" and also "€20 (sale)", which is named but shows that the file has currencies. False for a bare number or "F2P". */
function hasMarkedPrice(row: IncomingRow, map: FieldMap): boolean {
  if (!map.price || parseAmount(row[map.price]) == null || readPrice(row[map.price])?.isFree) return false;
  return /[\p{L}\p{Sc}]/u.test(String(row[map.price]));
}

function guessFieldMap(rows: IncomingRow[]): FieldMap {
  if (!rows.length) return {};
  const columns = Array.from(
    new Set(rows.flatMap((row) => Object.keys(row).map((key) => key.trim()))),
  );
  const find = (...patterns: RegExp[]) => {
    return (
      columns.find((col) => patterns.some((re) => re.test(col.toLowerCase()))) ?? undefined
    );
  };
  return {
    title: find(/title/, /name/, /game/),
    platform: find(/platform/, /system/),
    status: find(/status/, /state/),
    memberId: find(/member/, /player/, /profile/),
    accountId: find(/account/, /store/, /service/),
    price: find(/^(?!.*currency).*(price|cost)/),
    currencyCode: find(/currency/),
    // Leaves out "last played", and columns in minutes, which would be read as hours.
    playedHours: find(/^(?!.*(last|min|week)).*(hours.*play|play.*hours|play ?time|^hours?$)/),
    acquiredAt: find(/acquired/, /added/, /date/),
    // Other scores, such as Metacritic's, are not OpenCritic's.
    ocScore: find(/open ?critic/, /^oc[ _]?score/),
    ttbMedianMainH: find(/ttb/, /howlong/, /main/),
    services: find(/service/, /subscription/, /tag/),
  };
}
