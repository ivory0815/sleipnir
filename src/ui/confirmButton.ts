import { button, h } from './dom';

/** Taste mit Rückfrage an Ort und Stelle. Eigene Rückfrage, weil confirm() in Bluefy ungeprüft ist. */
export function confirmButton(
  label: string,
  question: string,
  action: () => void,
  { yes = `Ja, ${label.toLowerCase()}`, no = 'Behalten', needed = () => true }: { yes?: string; no?: string; /** false = ohne Rückfrage */ needed?: () => boolean } = {},
): HTMLElement {
  const element = h('div', { class: 'confirm' });
  const ask = button(label, () => {
    if (!needed()) return action();
    element.replaceChildren(
      h('span', {}, question),
      button(yes, () => {
        reset();
        action();
      }, 'danger'),
      button(no, reset),
    );
  });
  function reset(): void {
    element.replaceChildren(ask);
  }
  reset();
  return element;
}
