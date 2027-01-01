type Child = Node | string | null | undefined | false;

interface Attributes {
  class?: string;
  type?: string;
  disabled?: boolean;
  onclick?: () => void;
  [name: `aria-${string}` | `data-${string}`]: string;
  role?: string;
  id?: string;
}

/** Baut ein Element. Texte landen immer als Text im DOM, nie als HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'onclick') element.addEventListener('click', value as unknown as () => void);
    else if (typeof value === 'boolean') element.toggleAttribute(name, value);
    else if (value !== undefined) element.setAttribute(name, String(value));
  }
  element.append(...children.filter((child): child is Node | string => Boolean(child)));
  return element;
}

export function button(label: string, onclick: () => void, variant = ''): HTMLButtonElement {
  return h('button', { type: 'button', class: `button ${variant}`.trim(), onclick }, label);
}

/** Setzt Text nur bei Änderung, damit markierter Text nicht ständig verloren geht. */
export function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export function card(title: string, ...children: Child[]): HTMLElement {
  return h('section', { class: 'card' }, h('h2', {}, title), ...children);
}

/** Beschriftete Werteliste mit einzeln aktualisierbaren Einträgen. */
export function facts<K extends string>(labels: Readonly<Record<K, string>>): {
  element: HTMLElement;
  set(key: K, text: string): void;
} {
  const values = new Map<string, HTMLElement>();
  const element = h('dl', { class: 'facts' });
  for (const [key, label] of Object.entries<string>(labels)) {
    const value = h('dd', {}, '–');
    values.set(key, value);
    element.append(h('div', {}, h('dt', {}, label), value));
  }
  return {
    element,
    set(key, text) {
      const target = values.get(key);
      if (target) setText(target, text);
    },
  };
}

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

export function svg(tag: string, attributes: Record<string, string>): SVGElement {
  const element = document.createElementNS(SVG_NAMESPACE, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

/** Umschalter mit mehreren Möglichkeiten. */
export function segmented<T extends string>(
  options: readonly { value: T; label: string; disabled?: boolean }[],
  initial: T,
  onSelect: (value: T) => void,
): HTMLElement {
  const buttons = options.map(({ value, label, disabled = false }) => {
    const item = h('button', { type: 'button', disabled, 'aria-pressed': String(value === initial) }, label);
    item.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === item));
      onSelect(value);
    });
    return item;
  });
  return h('div', { class: 'segmented', role: 'group' }, ...buttons);
}

/** Schieberegler mit Beschriftung und Wert. */
export function slider(
  label: string,
  { min, max, step = 1, value, unit }: { min: number; max: number; step?: number; value: number; unit: string },
  onInput: (value: number) => void,
): HTMLElement {
  const input = h('input', { type: 'range', 'aria-label': label });
  Object.assign(input, { min: String(min), max: String(max), step: String(step) });
  input.value = String(value);
  const output = h('output', {}, `${value} ${unit}`);
  input.addEventListener('input', () => {
    setText(output, `${input.value} ${unit}`);
    onInput(Number(input.value));
  });
  return h('label', { class: 'slider' }, h('span', {}, label), input, output);
}

/** Kästchen mit Beschriftung. */
export function checkbox(label: string, initial: boolean, onChange: (on: boolean) => void): HTMLElement {
  const input = h('input', { type: 'checkbox' });
  input.checked = initial;
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: 'check' }, input, label);
}

export interface View {
  readonly element: HTMLElement;
  /** Etwa viermal pro Sekunde aufgerufen, auch wenn die Ansicht verdeckt ist. */
  tick?(now: number): void;
  show?(): void;
  hide?(): void;
  /** Die ganze Seite wird verlassen: Grafikspeicher freigeben. */
  leave?(): void;
}
