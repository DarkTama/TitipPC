// Scroll-spy for the Settings pills, as a pure function (no DOM), so a node test can check it.
// sections: [{ id, top }] in page order, top = distance of the group's top edge from the viewport top.
// offset: where "the top of the page" is for the reader: the bottom of the sticky header and pill row.
// atEnd: the page is scrolled to its end, where the last groups can never reach the offset.
// Returns the id of the group being read: the last one whose top has passed the offset, else the first.
export function pickActive(sections, offset, atEnd = false) {
  if (!sections.length) return null;
  if (atEnd) return sections[sections.length - 1].id;
  let active = sections[0].id;
  for (const s of sections) {
    if (s.top <= offset + 1) active = s.id;
    else break;
  }
  return active;
}
