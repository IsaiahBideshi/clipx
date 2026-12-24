const TOUCHING_SECONDS = 0.001;

function getGap(section, next) {
  const gap = next.at - section.at - (section.end - section.start);
  return Math.abs(gap) < TOUCHING_SECONDS ? 0 : gap;
}

export function joinSections(sections) {
  const joined = [];
  for (const { start, end, at } of sections) {
    const last = joined[joined.length - 1];
    if (last) {
      last.gap = getGap(last, { at });
    }
    if (last && !last.gap && Math.abs(start - last.end) < TOUCHING_SECONDS) {
      last.end = end;
    } else {
      joined.push({ start, end, at, gap: 0 });
    }
  }
  return joined;
}

export function areValidSections(sections) {
  return (
    Array.isArray(sections) &&
    sections.length > 0 &&
    sections.every((section, index) => (
      [section.start, section.end, section.at].every(Number.isFinite) &&
      section.start >= 0 &&
      section.end > section.start &&
      (index === 0 || getGap(sections[index - 1], section) >= 0)
    ))
  );
}
