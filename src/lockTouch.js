const control = 'button, a, input, textarea, select, [role="scrollbar"]';

export function lockFingerPan() {
  const opts = { capture: true, passive: false };
  const prevent = (event) => event.preventDefault();
  document.addEventListener('gesturestart', prevent, opts);
  document.addEventListener('gesturechange', prevent, opts);
  document.addEventListener('gestureend', prevent, opts);
  document.addEventListener('touchstart', (event) => {
    if (event.touches.length > 1) event.preventDefault();
  }, opts);
  document.addEventListener('touchmove', (event) => {
    if (event.touches.length > 1) {
      event.preventDefault();
      return;
    }
    const target = event.target;
    if (target.closest?.('.review-card') || !target.closest?.('.play')) return;
    event.preventDefault();
  }, opts);
  let last = 0;
  document.addEventListener('touchend', (event) => {
    const now = Date.now();
    const again = now - last < 320;
    last = now;
    if (!again || event.target.closest?.(control)) return;
    event.preventDefault();
  }, opts);
}
