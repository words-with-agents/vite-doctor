const clamp = (value: number) => {
  if (Number.isNaN(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
};

export const meterLabel = (value: number) => `${clamp(value)}%`;
