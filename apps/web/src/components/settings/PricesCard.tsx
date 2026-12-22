import { useCallback, useEffect, useState } from "react";
import { countPricesWithoutCurrency, getPriceCurrency, setMissingCurrencies, setPriceCurrency } from "@/db";
import { currencyName } from "@/utils/currency";
import { CurrencySelect, SettingsCard, StatusLine, useTask } from "./ui";

export default function PricesCard() {
  const [currency, setCurrency] = useState<string | null>(null);
  const [missing, setMissing] = useState(0);
  const [missingCode, setMissingCode] = useState<string | null>(null);
  const { status, busy, run } = useTask();

  const refresh = useCallback(async () => {
    setCurrency(await getPriceCurrency());
    setMissing(await countPricesWithoutCurrency());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const label = missing === 1 ? "1 saved price has no currency" : `${missing.toLocaleString()} saved prices have no currency`;

  return (
    <SettingsCard
      title="Prices"
      description="Prices you already saved keep their own currency. Nothing is converted."
    >
      <CurrencySelect
        label="Currency for new prices"
        value={currency}
        onChange={(code) => {
          setCurrency(code);
          void setPriceCurrency(code);
        }}
      />
      {missing > 0 ? (
        <div className="space-y-3 rounded-lg border border-amber-600 p-4" role="group" aria-label={label}>
          <div>
            <h3 className="font-semibold">{label}</h3>
            <p className="text-sm text-zinc-600">
              They came from an import or edit that did not say. Pick the currency they were in. The amounts stay the
              same.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <CurrencySelect label="They were in" value={missingCode} onChange={setMissingCode} />
            <button
              type="button"
              className="btn-ghost disabled:opacity-50"
              disabled={!missingCode || busy}
              onClick={() =>
                run("Saving...", async () => {
                  const code = missingCode as string;
                  const changed = await setMissingCurrencies(code);
                  await refresh();
                  return `Set ${currencyName(code)} for ${changed} ${changed === 1 ? "price" : "prices"}.`;
                })
              }
            >
              Set for {missing} {missing === 1 ? "price" : "prices"}
            </button>
          </div>
        </div>
      ) : null}
      <StatusLine status={status} />
    </SettingsCard>
  );
}
