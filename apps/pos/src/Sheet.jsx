import { useEffect, useRef } from 'react';
import { Icon } from './Icon.jsx';

/** A dialog: a title, what it holds, and its buttons at the bottom. With `onSubmit` it is a form.
 *  Focus starts on the element marked data-focus, else on the first box to fill in. Escape closes it unless `locked`. */
export function Sheet({ title, footer, slim = false, locked = false, onClose, onSubmit, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    // On a touch screen, opening the keyboard at once would cover what the person came to read.
    const box = matchMedia('(pointer: fine)').matches
      && el.querySelector('.sheet-body :is(input:not([type=checkbox], [type=radio], [readonly]), select):enabled');
    (el.querySelector('[data-focus]') || box || el.querySelector('.sheet > header button')).focus();
    return () => el.close();
  }, []);
  const Body = onSubmit ? 'form' : 'div';
  return <dialog ref={dialog} className={slim ? 'slim' : undefined} aria-label={title} onCancel={e => {
    e.preventDefault();
    if (!locked) onClose();
  }}>
      <Body className="sheet" onSubmit={onSubmit}>
        <header><h1>{title}</h1><button type="button" className="icon-button" aria-label="Close" disabled={locked} onClick={onClose}><Icon name="close" /></button></header>
        <div className="sheet-body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </Body>
    </dialog>;
}
