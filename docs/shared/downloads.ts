// Sample rolling totals weekly, ending on the last reported day.
export function downloadHistory(days: number[], window: number) {
  const totals: number[] = [];
  for (let end = days.length; end >= window; end -= 7) {
    totals.unshift(days.slice(end - window, end).reduce((sum, day) => sum + day, 0));
  }
  return totals;
}
