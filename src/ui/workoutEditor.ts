import type { Services } from '../app';
import { errorText, formatDuration } from '../lib/format';
import { zoneOf } from '../ride/zones';
import type { Settings } from '../settings';
import { addToGroup, duplicateAt, insertAfter, itemAt, moveAt, newBlock, newGroup, removeAt, replaceAt, type Edited, type Path } from '../workout/edit';
import {
  averageTarget, BLOCK_NAMES, LIMITS, MAX_NAME, stepsOf, targetWatts, totalSeconds, workoutProblem,
  type BlockKind, type Target, type Workout, type WorkoutBlock, type WorkoutGroup, type WorkoutItem,
} from '../workout/workout';
import { confirmButton } from './confirmButton';
import { button, h, segmented, setText, type View } from './dom';
import { stepper } from './stepper';
import { createWorkoutProfile } from './workoutProfile';

const KINDS: readonly BlockKind[] = ['warmup', 'work', 'rest', 'cooldown'];
const clamp = (value: number, [min, max]: readonly [number, number]): number => Math.min(max, Math.max(min, value));
const samePath = (a: Path | null, b: Path): boolean => a !== null && a[0] === b[0] && a[1] === b[1];

/** Eigenes Training anlegen oder ändern. Links die Blöcke, rechts der gewählte mit großen Tasten. */
export function createWorkoutEditor({ workouts, recorder }: Services, settings: Settings, workout: Workout, isNew: boolean, done: (saved: Workout | null) => void): View {
  let { items } = workout;
  let path: Path | null = [0];
  let dirty = isNew;

  const name = h('input', { type: 'text', id: 'workout-name' });
  name.value = workout.name;
  name.maxLength = MAX_NAME;
  name.autocomplete = 'off';
  name.addEventListener('input', () => {
    dirty = true;
  });
  const caption = h('label', {}, 'Name');
  caption.htmlFor = name.id;

  const problem = h('p', { class: 'message', role: 'alert' });
  problem.hidden = true;
  const say = (text: string): void => {
    setText(problem, text);
    problem.hidden = text === '';
  };
  const total = h('p', { class: 'editor-total' });
  const profile = h('div', {});
  const list = h('ul', { class: 'editor-list' });
  const detail = h('section', { class: 'card editor-detail' });

  function apply(edited: Edited): void {
    ({ items, path } = edited);
    dirty = true;
    say('');
    render();
  }
  function choose(next: Path): void {
    path = next;
    render();
  }

  const targetText = ({ unit, value }: Target): string => (unit === 'watts' ? `${value} W` : `${value} %, ${Math.round(targetWatts({ unit, value }, settings.ftpWatts))} W`);

  function row(at: Path, item: WorkoutItem): HTMLElement {
    const content = item.type === 'group'
      ? [h('strong', {}, `${item.repeat} × wiederholen`), h('span', {}, formatDuration(totalSeconds(stepsOf({ items: [item] }, settings.ftpWatts)) * 1000))]
      : [
          h('strong', {}, BLOCK_NAMES[item.kind]),
          h('span', {}, formatDuration(item.seconds * 1000)),
          h('span', {}, targetText(item.target)),
          h('span', {}, item.cadence === null ? '' : `${item.cadence} U/min`),
        ];
    const element = h('button', { type: 'button', class: `editor-row${item.type === 'group' ? ' group' : ''}`, 'aria-pressed': String(samePath(path, at)) }, ...content);
    if (item.type === 'block') element.style.setProperty('--zone', zoneOf(targetWatts(item.target, settings.ftpWatts), settings.ftpWatts).color);
    element.addEventListener('click', () => choose(at));
    return element;
  }

  const line = (label: string, ...controls: HTMLElement[]): HTMLElement => h('div', { class: 'editor-line' }, h('h3', {}, label), ...controls);

  function blockDetail(at: Path, block: WorkoutBlock): HTMLElement[] {
    const change = (part: Partial<WorkoutBlock>): void => apply(replaceAt(items, at, { ...block, ...part }));
    const seconds = stepper('Dauer', [-60, -10, 10, 60], (by) => change({ seconds: clamp(block.seconds + by, LIMITS.seconds) }), (step) => (Math.abs(step) === 60 ? ' min' : ' s'));
    seconds.set(formatDuration(block.seconds * 1000));
    const { unit, value } = block.target;
    const target = stepper('Ziel', unit === 'ftp' ? [-10, -1, 1, 10] : [-25, -5, 5, 25], (by) => change({ target: { unit, value: clamp(value + by, LIMITS[unit]) } }));
    target.set(unit === 'ftp' ? `${value} %` : `${value} W`);
    const cadence = stepper('Trittfrequenz', [-5, 5], (by) => change({ cadence: block.cadence === null ? 85 : clamp(block.cadence + by, LIMITS.cadence) }));
    cadence.set(block.cadence === null ? 'frei' : `${block.cadence} U/min`);
    const free = button('Frei', () => change({ cadence: null }));
    free.disabled = block.cadence === null;
    cadence.element.append(free);
    const kinds = block.kind === 'test' ? [...KINDS, 'test' as const] : KINDS;
    return [
      line('Art', segmented<BlockKind>(kinds.map((kind) => ({ value: kind, label: BLOCK_NAMES[kind] })), block.kind, (kind) => change({ kind }))),
      line('Dauer', seconds.element),
      line(unit === 'ftp' ? `Ziel, ${Math.round(targetWatts(block.target, settings.ftpWatts))} W bei FTP ${Math.round(settings.ftpWatts)} W` : 'Ziel, unabhängig von der FTP',
        segmented<Target['unit']>([{ value: 'ftp', label: '% der FTP' }, { value: 'watts', label: 'Watt' }], unit, (next) => {
          if (next === unit) return;
          const watts = targetWatts(block.target, settings.ftpWatts);
          const amount = next === 'watts' ? Math.round(watts / 5) * 5 : Math.round((watts / settings.ftpWatts) * 100);
          change({ target: { unit: next, value: clamp(amount, LIMITS[next]) } });
        }),
        target.element,
      ),
      line('Trittfrequenz', cadence.element),
    ];
  }

  function groupDetail(at: Path, group: WorkoutGroup): HTMLElement[] {
    const repeat = stepper('Wiederholungen', [-1, 1], (by) => apply(replaceAt(items, at, { ...group, repeat: clamp(group.repeat + by, LIMITS.repeat) })));
    repeat.set(`${group.repeat} ×`);
    return [
      line('Wiederholungen', repeat.element),
      h('p', { class: 'hint' }, 'Die eingerückten Blöcke laufen so oft hintereinander.'),
      button('Block in die Gruppe', () => apply(addToGroup(items, at[0], newBlock()))),
    ];
  }

  function render(): void {
    const steps = stepsOf({ items }, settings.ftpWatts);
    setText(total, `${formatDuration(totalSeconds(steps) * 1000)} gesamt, ${steps.length} Blöcke, Ø ${Math.round(averageTarget(steps))} W`);
    profile.replaceChildren(createWorkoutProfile(steps, settings.ftpWatts).element);
    list.replaceChildren(...items.map((item, index) =>
      h('li', {}, row([index], item),
        item.type === 'group' && h('ul', { class: 'editor-inner' }, ...item.blocks.map((block, inner) => h('li', {}, row([index, inner], block))))),
    ));
    const chosen = path && itemAt(items, path);
    if (!path || !chosen) {
      detail.replaceChildren(h('p', { class: 'hint' }, 'Links einen Block antippen oder einen hinzufügen.'));
      return;
    }
    const at = path;
    const place = at[1] ?? at[0];
    const siblings = at[1] === undefined ? items.length : (items[at[0]] as WorkoutGroup).blocks.length;
    const up = button('Nach oben', () => apply(moveAt(items, at, -1)));
    const down = button('Nach unten', () => apply(moveAt(items, at, 1)));
    up.disabled = place === 0;
    down.disabled = place === siblings - 1;
    detail.replaceChildren(
      ...(chosen.type === 'group' ? groupDetail(at, chosen) : blockDetail(at, chosen)),
      h('div', { class: 'editor-actions' }, up, down,
        button('Verdoppeln', () => apply(duplicateAt(items, at))),
        button(chosen.type === 'group' ? 'Gruppe entfernen' : 'Entfernen', () => apply(removeAt(items, at)), 'danger'),
      ),
    );
  }

  const save = button('Speichern', () => {
    const next: Workout = { ...workout, name: name.value.trim(), items };
    const reason = workoutProblem(next);
    if (reason) return say(reason);
    save.disabled = true;
    workouts.save(next).then(
      () => done(next),
      (error: unknown) => {
        save.disabled = false;
        recorder.note('Training', `Speichern: ${errorText(error)}`);
        say(`Speichern gescheitert: ${errorText(error)}. Bitte noch einmal versuchen.`);
      },
    );
  }, 'primary');

  render();
  return {
    element: h('div', { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, isNew ? 'Neues Training' : 'Training bearbeiten'),
        h('div', { class: 'actions' }, confirmButton('Abbrechen', 'Änderungen verwerfen?', () => done(null), { yes: 'Ja, verwerfen', no: 'Weiter bearbeiten', needed: () => dirty }), save),
      ),
      problem,
      h('div', { class: 'grid' },
        h('div', { class: 'stack' },
          h('section', { class: 'card' }, h('div', { class: 'text-field' }, caption, name), total, profile),
          list,
          h('div', { class: 'actions' },
            button('Block hinzufügen', () => apply(insertAfter(items, path, newBlock()))),
            button('Wiederholung hinzufügen', () => apply(insertAfter(items, path, newGroup()))),
          ),
        ),
        detail,
      ),
    ),
  };
}
