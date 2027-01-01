import { hintLines, type FuelHint } from '../ride/fuel';
import { h } from './dom';

/** Kurzer Hinweis oben in der Mitte. */
export function createFuelHint(): { element: HTMLElement; set(hint: FuelHint | null): void } {
  const element = h('div', { class: 'ride-fuel', role: 'status' });
  element.hidden = true;
  let shown: FuelHint | null = null;
  return {
    element,
    set(hint) {
      element.hidden = hint === null;
      if (hint === shown) return;
      shown = hint;
      if (hint) element.replaceChildren(...hintLines(hint).map(({ name, text }) => h('p', {}, h('strong', {}, name), h('span', {}, text))));
    },
  };
}
