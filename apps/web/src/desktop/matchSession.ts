import { normalizeTitle, type Identity, type LibraryItem } from "@tracker/core";

/** The program that was in front, as the desktop app reports it. */
export type PlayedProgram = {
  exe: string;
  /** Its folder under `steamapps\common`, if Steam installed it. */
  folder: string | null;
};

const lastPart = (path?: string | null) => path?.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();

/** Finds the game in the library, or null for every other program. Null must never be stored. */
export function findPlayedGame(
  { exe, folder }: PlayedProgram,
  identities: Identity[],
  library: LibraryItem[],
): string | null {
  if (folder) {
    const wanted = folder.toLowerCase();
    const item = library.find((row) => lastPart(row.installDir ?? row.installPath) === wanted);
    if (item) return item.identityId;
  }
  for (const name of [folder, exe.replace(/\.exe$/i, "")]) {
    const wanted = name ? normalizeTitle(name) : "";
    const identity = wanted ? identities.find((row) => normalizeTitle(row.title) === wanted) : undefined;
    if (identity) return identity.id;
  }
  return null;
}
