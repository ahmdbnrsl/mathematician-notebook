/** Lowest unused exact title. Gaps may be reused; custom spellings are untouched. */
export function nextUntitledTitle(existingTitles: Iterable<string>): string {
  const titles = new Set(existingTitles);
  let number = 1;
  while (titles.has(`Untitled notebook ${number}`)) number++;
  return `Untitled notebook ${number}`;
}
