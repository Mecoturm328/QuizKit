// Small pure decisions shared by the keyboard/touch hook and regression tests.
//
// Keyboard on the practice page (desktop only):
//   ← / →            previous / next question
//   ↑ / ↓            move between the answer options of an unanswered choice
//                    question (optionCount > 0). No wrapping: past the first or
//                    last option, and from the page while the options are out
//                    of view, the page scrolls as usual so a long stem stays
//                    readable. Holding the key keeps stepping.
//   Enter            on an option reached by keyboard: select it (the browser
//                    clicks the button; multiple choice toggles). On the option
//                    already selected in a single-choice question: submit.
//                    Anywhere else on the question — including an option that
//                    merely has focus from a mouse click — submit.
//   ⌘/Ctrl + Enter   submit from anywhere on the question — the only way to
//                    submit a multiple-choice answer while an option has focus.
//
// optionIndex is the focused option's place among the enabled options (-1 when
// focus is elsewhere). canEnterOptions says whether the arrow pressed may move
// focus into the options from outside; the hook works that out from layout
// (the option it would land on is in view, and ↑ only from below them).
// optionKeyboardFocused separates an option reached by ↑/↓ or Tab from one
// that only holds focus because it was clicked; optionInView whether that
// option still shows on screen.
export function practiceKeyboardAction({
  key,
  enabled = true,
  isMobile = false,
  modalOpen = false,
  repeat = false,
  isComposing = false,
  keyCode,
  defaultPrevented = false,
  altKey = false,
  ctrlKey = false,
  metaKey = false,
  shiftKey = false,
  targetKind = 'plain',
  canPrevious = false,
  canNext = false,
  canSubmit = false,
  optionCount = 0,
  optionIndex = -1,
  canEnterOptions = false,
  optionKeyboardFocused = false,
  optionInView = true,
  optionSelected = false,
  multiple = false
}) {
  if (!enabled || isMobile || modalOpen || isComposing || keyCode === 229 || defaultPrevented) return null;
  if (key === 'Enter' && (metaKey || ctrlKey) && !altKey && !shiftKey) {
    return !repeat && canSubmit && !['widget', 'outside-control'].includes(targetKind) ? 'submit' : null;
  }
  if (altKey || ctrlKey || metaKey || shiftKey) return null;
  if (['editable', 'widget', 'outside-control'].includes(targetKind)) return null;
  const onOption = targetKind === 'answer-option';
  // ↑/↓ run before the repeat guard: holding the key steps through the options
  // like a menu instead of focusing one and then scrolling it away.
  if ((key === 'ArrowDown' || key === 'ArrowUp') && optionCount > 0 && ['plain', 'answer-option', 'control'].includes(targetKind)) {
    const action = key === 'ArrowDown' ? 'option-next' : 'option-previous';
    if (onOption && optionIndex >= 0) {
      const to = optionIndex + (key === 'ArrowDown' ? 1 : -1);
      return to >= 0 && to < optionCount ? action : null;
    }
    return canEnterOptions ? action : null;
  }
  // A held Enter on an option would make the browser click it on every repeat,
  // toggling a multiple-choice option back and forth: swallow those repeats.
  if (repeat) return key === 'Enter' && onOption ? 'ignore' : null;
  if (targetKind === 'blank-input') return key === 'Enter' && canSubmit ? 'submit' : null;
  if (key === 'ArrowLeft') return canPrevious ? 'previous' : null;
  if (key === 'ArrowRight') return canNext ? 'next' : null;
  if (key === 'Enter') {
    // An option reached by keyboard is chosen by the browser's own button
    // activation, so nothing is returned (and the default is not prevented).
    // Only Enter again on the single-choice option already chosen submits.
    // Focus can stay on an option the page has since scrolled away from (↑ to
    // re-read the stem): show it first rather than tick something off-screen.
    if (onOption && optionKeyboardFocused && !optionInView) return 'reveal-option';
    if (onOption && optionKeyboardFocused) return optionSelected && !multiple && canSubmit ? 'submit' : null;
    // Chrome focuses a button on mouse click without showing it; Enter there
    // still submits, as it did before the arrow keys existed.
    if ((targetKind === 'plain' || onOption) && canSubmit) return 'submit';
  }
  return null;
}
export function practiceSwipeAction({
  dx,
  dy,
  duration = 0,
  singleTouch = true,
  enabled = true,
  canPrevious = false,
  canNext = false
}) {
  if (!enabled || !singleTouch || duration < 0 || duration > 1300 || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return null;
  return dx < 0 ? canNext ? 'next' : null : canPrevious ? 'previous' : null;
}
