import { useLayoutEffect, useRef } from 'react';
import { Icon } from './Icon.jsx';

// A sheet is gone from the page as soon as it is closed, so what slides away is a picture of it. One at a time.
let leaving = null;

function slideAway(el) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const picture = document.createElement('div');
  picture.className = 'leaving';
  picture.inert = true;
  picture.append(el.cloneNode(true));
  // A copy of a dropdown forgets what was chosen.
  const chosen = el.querySelectorAll('select');
  picture.querySelectorAll('select').forEach((copy, i) => { copy.selectedIndex = chosen[i].selectedIndex; });
  document.body.append(picture);
  picture.querySelector('.sheet-body').scrollTop = el.querySelector('.sheet-body').scrollTop;
  leaving = { picture, el };
  setTimeout(() => picture.remove(), 200); // as long as its animation in styles.css
}

/** A dialog: a title, what it holds, and its buttons at the bottom. With `onSubmit` it is a form.
 *  Focus starts on the element marked data-focus, else on the first box to fill in, and goes back to where it was on closing.
 *  Escape closes it unless `locked`. */
export function Sheet({ title, footer, slim = false, locked = false, onClose, onSubmit, children }) {
  const dialog = useRef(null);
  // Before the browser paints, and while the dialog is still on the page when it closes: only then does focus go back.
  useLayoutEffect(() => {
    const el = dialog.current;
    if (leaving?.picture.isConnected) {
      leaving.picture.remove();
      // One sheet in the place of another does not slide in again.
      if (leaving.el !== el && leaving.el.className === el.className) el.style.animation = 'none';
    }
    el.showModal();
    // On a touch screen, opening the keyboard at once would cover what the person came to read.
    const box = matchMedia('(pointer: fine)').matches
      && el.querySelector('.sheet-body :is(input:not([type=checkbox], [type=radio], [type=file], [readonly]), select, textarea):enabled');
    (el.querySelector('[data-focus]') || box || el.querySelector('.sheet > header button')).focus();
    return () => {
      slideAway(el);
      el.close();
    };
  }, []);
  const Body = onSubmit ? 'form' : 'div';
  return <dialog ref={dialog} className={slim ? 'slim' : ''} aria-label={title} onCancel={e => {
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
