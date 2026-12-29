import { minVersion, satisfies, subset, validRange } from "semver";

export function rangeInMajor(range: string | undefined) {
  if (!range || !validRange(range)) return undefined;
  const minimum = minVersion(range);
  return minimum &&
    !minimum.prerelease.length &&
    satisfies(minimum, range) &&
    subset(range, `${minimum.major}.x`)
    ? minimum
    : undefined;
}
