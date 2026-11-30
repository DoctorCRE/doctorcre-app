const boundNotes = new WeakSet<HTMLTextAreaElement>();

export function bindNoteBullets(note: HTMLTextAreaElement | null, key: "Enter" | "Shift+Enter" = "Enter") {
  if (!note || boundNotes.has(note)) return;
  boundNotes.add(note);
  note.addEventListener("keydown", (event) => {
    if (
      event.key !== "Enter" ||
      event.isComposing ||
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey !== (key === "Shift+Enter") ||
      note.readOnly ||
      note.disabled
    )
      return;

    const { value, selectionStart: start, selectionEnd: end } = note;
    const lineStart = value.slice(0, start).lastIndexOf("\n") + 1;
    const nextBreak = value.indexOf("\n", start);
    const lineEnd = nextBreak === -1 ? value.length : nextBreak;
    const line = value.slice(lineStart, lineEnd);
    const marker = /^[\t ]*-[\t ]+/.exec(line)?.[0];
    if (!marker || start < lineStart + marker.length || end > lineEnd) return;

    event.preventDefault();
    // Native text commands keep these edits on the textarea's undo stack.
    if (line.slice(marker.length).trim()) {
      note.ownerDocument.execCommand("insertText", false, `\n${marker}`);
    } else {
      note.setSelectionRange(lineStart, lineEnd);
      note.ownerDocument.execCommand("delete");
    }
  });
}
