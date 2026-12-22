/**
 * Cut the parameters off every web address in a text. Steam and RAWG take their
 * key as a parameter, so an error that quotes a request would otherwise reveal it.
 */
export function withoutUrlParameters(text: string): string {
  return text.replace(/(https?:\/\/[^\s"'\\?)]*)\?[^\s"'\\)]*/gi, "$1");
}
