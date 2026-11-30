const dragSurface = '.stage, .conveyor';

export function lockFingerPan() {
  const opts = { capture: true, passive: false };
  const prevent = (event) => {
    if (event.target.closest?.(dragSurface)) event.preventDefault();
  };
  document.addEventListener('gesturestart', prevent, opts);
  document.addEventListener('gesturechange', prevent, opts);
  document.addEventListener('gestureend', prevent, opts);
  document.addEventListener('touchstart', (event) => {
    if (event.touches.length > 1) prevent(event);
  }, opts);
  document.addEventListener('touchmove', prevent, opts);
}
