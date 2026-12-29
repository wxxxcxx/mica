// Markdown destination escaping shared by Link and Image renderers.
export function angleDest(dest: string): string {
  return /[\s()]/.test(dest) ? `<${dest.replace(/>/g, "%3E")}>` : dest;
}
