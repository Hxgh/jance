export function translator(
  messages: Record<string, Record<string, string>>,
  choice: string, system: readonly string[], fallback: string,
) {
  const locales = Object.keys(messages);
  for (const tag of choice === "system" ? system : [choice]) {
    const lang = tag.toLowerCase();
    const exact = locales.find(k => k.toLowerCase() === lang);
    const key = exact ?? locales.find(k => k.split("-")[0].toLowerCase() === lang.split("-")[0]);
    if (key) return (id: string) => messages[key][id] ?? messages[fallback]?.[id] ?? id;
  }
  return (id: string) => messages[fallback]?.[id] ?? id;
}
