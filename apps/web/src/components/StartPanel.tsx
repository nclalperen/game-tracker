import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getPriceCurrency, setPriceCurrency } from "@/db";
import { isTauri } from "@/desktop/bridge";
import { addSampleGames } from "@/utils/seed";
import RestoreBackup from "@/components/RestoreBackup";
import { CurrencySelect, StatusLine, useTask } from "@/components/settings/ui";

function Way({ title, text, children }: { title: string; text: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-zinc-200 p-5">
      <h3 className="text-lg font-semibold">{title}</h3>
      <p className="flex-1 text-sm text-zinc-600">{text}</p>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

/** Shown in place of an empty library. */
export default function StartPanel() {
  const navigate = useNavigate();
  const [currency, setCurrency] = useState<string | null>(null);
  const samples = useTask();

  useEffect(() => {
    void getPriceCurrency().then(setCurrency);
  }, []);

  const device = isTauri ? "computer" : "browser";

  return (
    <section className="card space-y-6 !p-6 sm:!p-8" aria-labelledby="start-title">
      <div className="space-y-1">
        <h2 id="start-title" className="text-2xl font-semibold">
          Where are your games now?
        </h2>
        <p className="text-sm text-zinc-600">Pick one to fill your library. You can use the others later.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Way
          title="On Steam"
          text={
            isTauri
              ? "Brings in the games you own, your playtime and what is installed. You need your Steam profile link and a free Steam key."
              : "Importing from Steam needs the desktop app, because Steam does not allow it from a browser."
          }
        >
          {isTauri ? (
            <button type="button" className="btn" onClick={() => navigate("/settings#steam")}>
              Connect Steam
            </button>
          ) : null}
        </Way>
        <Way
          title="In a spreadsheet"
          text="A CSV or JSON file from any list or tracker. You choose which column is which."
        >
          <button
            type="button"
            className={isTauri ? "btn-ghost" : "btn"}
            onClick={() => window.dispatchEvent(new CustomEvent("gt:show-enrichment"))}
          >
            Choose a file
          </button>
        </Way>
        <Way title="In a backup" text="A file you saved from Game Tracker, on this computer or another one.">
          <RestoreBackup />
        </Way>
      </div>

      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        <span className="text-zinc-600">Not ready yet?</span>
        <button
          type="button"
          className="font-semibold text-emerald-700 underline underline-offset-4 [[data-theme=dark]_&]:text-emerald-400"
          disabled={samples.busy}
          onClick={() =>
            samples.run("Adding sample games...", async () => {
              await addSampleGames();
              return null;
            })
          }
        >
          Look around with sample games
        </button>
        <StatusLine status={samples.status} />
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4 border-t border-zinc-200 pt-5">
        <CurrencySelect
          label="Currency for new prices"
          value={currency}
          onChange={(code) => {
            setCurrency(code);
            void setPriceCurrency(code);
          }}
        />
        <p className="max-w-md text-sm text-zinc-600">
          Your library is stored only in this {device}. Save a backup from Settings once it has games in it.
        </p>
      </div>
    </section>
  );
}
