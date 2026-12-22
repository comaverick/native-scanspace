import { useEffect, useRef } from 'react';

/** A sheet over the screen. Focus starts on the element marked data-focus; Escape closes it unless `locked`. */
export function Sheet({ label, locked = false, onClose, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    el.querySelector('[data-focus]').focus();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} aria-label={label} onCancel={e => {
    e.preventDefault();
    if (!locked) onClose();
  }}>{children}</dialog>;
}
