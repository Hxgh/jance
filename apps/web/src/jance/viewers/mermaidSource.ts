// T3 MermaidViewer guard: reject external resources before layout, including YAML metadata.
export function safeDiagram(text: string) {
  return text.length <= 64 * 1024 && !/%%\s*\{|^\s*---|<\/?[A-Za-z]|<[!?]|@\s*\{|\b(?:img|image)\s*:|url\s*\(|@import|(?:https?|data|blob|file):/im.test(text);
}
