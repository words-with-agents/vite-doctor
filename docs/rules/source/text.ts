export function yamlString(value: string) {
  return JSON.stringify(value);
}

export function escapeMarkdownText(value: string) {
  return value.replace(
    /`[^`\n]+`|\b[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*(?:<[^<>\n]+>)?\((?:[^()\n]|\([^()\n]*\))*\)|<\/?[A-Za-z][^<>\n]*>/g,
    (match) => (match.startsWith("`") ? match : `\`${match.replace(/`/g, "\\`")}\``),
  );
}

export function trimCode(value: string) {
  return value.replace(/^\n+|\s+$/g, "");
}

export function slugSegment(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
