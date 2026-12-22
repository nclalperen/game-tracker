import { Link, useLocation } from "react-router-dom";
import ImportExport from "@/components/ImportExport";
import AdvancedSection from "@/components/settings/AdvancedSection";
import AiSection from "@/components/settings/AiSection";
import GeneralSection from "@/components/settings/GeneralSection";
import KeysCard from "@/components/settings/KeysCard";
import PricesCard from "@/components/settings/PricesCard";
import SourcesSection from "@/components/settings/SourcesSection";
import StartOverCard from "@/components/settings/StartOverCard";
import SteamSection from "@/components/settings/SteamSection";

function KeysAndDataSection() {
  return (
    <>
      <KeysCard />
      <ImportExport />
      <PricesCard />
      <StartOverCard />
    </>
  );
}

/** Each section has its own address, such as /settings#keys, so other pages can link to it. */
const SECTIONS = [
  { id: "general", label: "General", Content: GeneralSection },
  { id: "keys", label: "Keys and data", Content: KeysAndDataSection },
  { id: "steam", label: "Steam", Content: SteamSection },
  { id: "sources", label: "Game info sources", Content: SourcesSection },
  { id: "ai", label: "AI", Content: AiSection },
  { id: "advanced", label: "Advanced", Content: AdvancedSection },
];

export default function SettingsPage() {
  const { hash } = useLocation();
  const current = SECTIONS.find(({ id }) => `#${id}` === hash) ?? SECTIONS[0];
  const { Content } = current;

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <div className="flex flex-col gap-6 md:flex-row md:items-start">
        <nav aria-label="Settings sections" className="flex flex-wrap gap-1 md:w-48 md:flex-none md:flex-col">
          {SECTIONS.map(({ id, label }) => (
            <Link
              key={id}
              to={`#${id}`}
              aria-current={id === current.id ? "page" : undefined}
              className={`rounded-lg px-3 py-2 text-sm ${
                id === current.id
                  ? "bg-emerald-100 font-semibold text-emerald-900 [[data-theme=dark]_&]:bg-emerald-950 [[data-theme=dark]_&]:text-emerald-100"
                  : "font-medium hover:bg-zinc-200 [[data-theme=dark]_&]:hover:bg-zinc-800"
              }`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <div className="min-w-0 max-w-3xl flex-1 space-y-5">
          <Content />
        </div>
      </div>
    </div>
  );
}
