export default function (value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "_");
}
