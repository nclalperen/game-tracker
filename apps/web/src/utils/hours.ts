/** The length of a game exactly as it is known, such as "23.1 h". */
export function formatLength(hours: number): string {
  return `${hours} h`;
}

/** Playing time: with one decimal below ten hours, in whole hours from there on. */
export function formatPlayed(hours: number): string {
  return `${hours >= 10 ? Math.round(hours) : Math.round(hours * 10) / 10} h`;
}
