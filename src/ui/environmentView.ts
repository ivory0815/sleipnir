import { readEnvironment } from '../diagnostics/environment';
import type { Recorder } from '../diagnostics/recorder';
import { formatClock } from '../lib/format';
import { card, h, type View } from './dom';

export function createEnvironmentView(recorder: Recorder): View {
  const environment = h('dl', { class: 'environment' });
  const notes = h('ol', { class: 'log notes', 'aria-label': 'Ereignisse' });

  return {
    element: h('div', { class: 'grid' }, card('Umgebung', environment), card('Ereignisse', notes)),
    show() {
      environment.replaceChildren(
        ...readEnvironment().map(({ label, value, ok }) =>
          h('div', { 'data-tone': ok === null ? 'idle' : ok ? 'good' : 'bad' }, h('dt', {}, label), h('dd', {}, value)),
        ),
      );
      notes.replaceChildren(
        ...recorder.notes
          .last(100)
          .reverse()
          .map((entry) =>
            h('li', {}, h('time', {}, formatClock(entry.at)), h('span', { class: 'source' }, entry.source), h('span', {}, entry.text)),
          ),
      );
      if (notes.childElementCount === 0) notes.append(h('li', {}, 'Noch keine Ereignisse.'));
    },
  };
}
