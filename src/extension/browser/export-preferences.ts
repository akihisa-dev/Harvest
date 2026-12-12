const sourcePagePreferenceKey = "harvest.includeSourcePage";

export function saveSourcePagePreference(include: boolean, storage?: Storage): boolean {
  try {
    (storage ?? localStorage).setItem(sourcePagePreferenceKey, String(include));
    return true;
  } catch {
    return false;
  }
}
