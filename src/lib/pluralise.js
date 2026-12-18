// "1 day", "2 days", "1 entry", "3 entries".
export function pluralise(count, singular, plural = `${singular}s`) {
  return `${count} ${Number(count) === 1 ? singular : plural}`;
}
