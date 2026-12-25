export function stripFrontmatter(content: string): string {
  if (content.startsWith("---")) {
    const end = content.indexOf("\n---", 3);
    if (end !== -1) {
      let offset = end + 4;
      if (content[offset] === "\r") offset += 1;
      if (content[offset] === "\n") offset += 1;
      return content.slice(offset);
    }
  }
  if (content.startsWith("+++")) {
    const end = content.indexOf("\n+++", 3);
    if (end !== -1) {
      let offset = end + 4;
      if (content[offset] === "\r") offset += 1;
      if (content[offset] === "\n") offset += 1;
      return content.slice(offset);
    }
  }
  if (content.startsWith("{")) {
    const end = content.indexOf("\n}\n");
    if (end !== -1) return content.slice(end + 3);
  }
  return content;
}
