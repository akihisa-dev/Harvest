const sourcePagePreferenceKey = "harvest.includeSourcePage";
export function saveSourcePagePreference(include, storage) {
    try {
        (storage ?? localStorage).setItem(sourcePagePreferenceKey, String(include));
        return true;
    }
    catch {
        return false;
    }
}
