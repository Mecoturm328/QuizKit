// Small pure decisions shared by the keyboard/touch hook and regression tests.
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
  canSubmit = false
}) {
  if (!enabled || isMobile || modalOpen || repeat || isComposing || keyCode === 229 || defaultPrevented || altKey || ctrlKey || metaKey || shiftKey) return null;
  if (['editable', 'widget', 'outside-control'].includes(targetKind)) return null;
  if (targetKind === 'blank-input') return key === 'Enter' && canSubmit ? 'submit' : null;
  if (key === 'ArrowLeft') return canPrevious ? 'previous' : null;
  if (key === 'ArrowRight') return canNext ? 'next' : null;
  if (key === 'Enter' && canSubmit && ['plain', 'answer-option'].includes(targetKind)) return 'submit';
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
