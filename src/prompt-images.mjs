import { splitFences, mapOutsideFences } from '../server/rich-text.mjs';
// Fenced code is split out first, so an image marker written inside code is
// part of the code rather than a place to put the picture.
export function promptParts(question) {
  const images = question.promptImages || [],
    used = new Set(),
    parts = [];
  for (const segment of splitFences(question.prompt || '', {
    strict: true
  })) {
    if ('code' in segment) {
      parts.push(segment);
      continue;
    }
    const text = segment.text;
    let end = 0;
    for (const m of text.matchAll(/【图(\d+)】/g)) {
      const index = Number(m[1]) - 1;
      if (!images[index]) continue;
      if (m.index > end) parts.push({
        text: text.slice(end, m.index)
      });
      parts.push({
        image: images[index],
        index
      });
      used.add(index);
      end = m.index + m[0].length;
    }
    if (end < text.length) parts.push({
      text: text.slice(end)
    });
  }
  images.forEach((image, index) => {
    if (!used.has(index)) parts.push({
      image,
      index
    });
  });
  return parts;
}
export function removePromptImage(question, index) {
  return {
    ...question,
    promptImages: (question.promptImages || []).filter((_, i) => i !== index),
    // Renumber the markers in the text only: a 【图N】 inside a code block is
    // part of the code and must come through unchanged.
    prompt: mapOutsideFences(question.prompt, text => text.replace(/【图(\d+)】/g, (marker, n) => Number(n) === index + 1 ? '' : Number(n) > index + 1 ? `【图${Number(n) - 1}】` : marker), {
      strict: true
    })
  };
}
export function movePromptImage(question, from, to) {
  const images = [...(question.promptImages || [])];
  if (to < 0 || to >= images.length) return question;
  [images[from], images[to]] = [images[to], images[from]];
  // Markers identify display slots: moving an image also changes what appears at that slot.
  return {
    ...question,
    promptImages: images
  };
}
