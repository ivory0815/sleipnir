import { button, h, setText } from './dom';

const text = (step: number, unit: string): string => `${step < 0 ? '−' : '+'}${unit === ' min' ? Math.abs(step) / 60 : Math.abs(step)}${unit}`;

/** Wert zwischen großen Tasten, z. B. −25 −5 200 W +5 +25. Ohne Tastatur und ohne Ziehen zu bedienen. */
export function stepper(label: string, steps: readonly number[], onStep: (by: number) => void, unitOf: (step: number) => string = () => ''): { element: HTMLElement; set(value: string): void } {
  const value = h('output', { class: 'setting-value', 'aria-label': label });
  const keys = steps.map((step) => {
    const key = button(text(step, unitOf(step)), () => onStep(step), 'step');
    key.setAttribute('aria-label', `${label} ${text(step, unitOf(step))}`);
    return key;
  });
  const middle = steps.filter((step) => step < 0).length;
  return {
    element: h('div', { class: 'stepper', role: 'group', 'aria-label': label }, ...keys.slice(0, middle), value, ...keys.slice(middle)),
    set: (shown) => setText(value, shown),
  };
}
