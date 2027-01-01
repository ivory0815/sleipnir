import type { Services } from '../app';
import { errorText } from '../lib/format';
import type { PowerMode } from '../ride/session';
import { saveSettings, type Settings } from '../settings';
import { copyOf, newWorkout } from '../workout/edit';
import { TEMPLATES } from '../workout/templates';
import { averageTarget, stepsOf, totalSeconds, type Workout } from '../workout/workout';
import { confirmButton } from './confirmButton';
import { button, card, h, segmented, setText, type View } from './dom';
import { stepper } from './stepper';
import { createWorkoutProfile } from './workoutProfile';

const MODES: readonly { value: PowerMode; label: string }[] = [
  { value: 'erg', label: 'ERG' },
  { value: 'sim', label: 'Strecke' },
];
const MODE_HINT: Readonly<Record<PowerMode, string>> = {
  erg: 'Die Rolle hält die Zielleistung jedes Blocks selbst. Du trittst nur.',
  sim: 'Die Rolle folgt der Steigung der Strecke. Die App nennt die Zielleistung, du hältst sie mit Gängen und Trittfrequenz.',
};

/** "47 min, Ø 141 W" */
export function workoutFacts(workout: Workout, ftpWatts: number): string {
  const steps = stepsOf(workout, ftpWatts);
  return `${Math.round(totalSeconds(steps) / 60)} min, Ø ${Math.round(averageTarget(steps))} W`;
}

/** Auswahl des Trainings, Widerstand und FTP. */
export function createWorkoutsView({ workouts, recorder }: Services, settings: Settings, actions: { back(): void; edit(workout: Workout, isNew: boolean): void }): View {
  const templates = h('ul', { class: 'routes' });
  const own = h('ul', { class: 'routes' });
  const ownEmpty = h('p', { class: 'hint' }, 'Noch keine. „Neues Training“ beginnt von vorn, „Kopieren“ mit einer Vorlage.');
  const status = h('p', { class: 'hint', role: 'status' });
  status.hidden = true;
  const say = (text: string, bad = false): void => {
    setText(status, text);
    status.classList.toggle('message', bad);
    status.hidden = text === '';
  };
  const save = (): void => {
    if (!saveSettings(settings)) say('Der Browser speichert die Auswahl nicht, sie gilt bis zum Neuladen.');
  };

  const modeHint = h('p', { class: 'hint' }, MODE_HINT[settings.workoutMode]);
  const ftp = stepper('FTP', [-25, -5, 5, 25], (by) => {
    settings.ftpWatts = Math.min(600, Math.max(50, Math.round(settings.ftpWatts) + by));
    save();
    render();
  });

  function item(id: string, ...content: (HTMLElement | false)[]): HTMLElement {
    const chosen = (workouts.find(settings.workout)?.id ?? '') === id;
    const element = h('button', { type: 'button', class: 'route', 'aria-pressed': String(chosen), 'data-workout': id }, ...content);
    element.addEventListener('click', () => {
      settings.workout = id;
      save();
      for (const other of document.querySelectorAll<HTMLElement>('[data-workout]')) other.setAttribute('aria-pressed', String(other === element));
    });
    return element;
  }

  function row(workout: Workout): HTMLElement {
    const isOwn = workouts.own.includes(workout);
    return h('li', {},
      item(workout.id,
        h('strong', {}, workout.name),
        h('span', { class: 'route-kind' }, workoutFacts(workout, settings.ftpWatts)),
        createWorkoutProfile(stepsOf(workout, settings.ftpWatts), settings.ftpWatts).element,
        workout.description !== undefined && h('span', { class: 'route-facts' }, workout.description),
      ),
      h('div', { class: 'actions' },
        isOwn && button('Bearbeiten', () => actions.edit(workout, false)),
        button('Kopieren', () => actions.edit(copyOf(workout, Date.now()), true)),
        isOwn && confirmButton('Löschen', 'Training löschen?', () => {
          workouts.remove(workout.id).then(
            () => {
              if (settings.workout === workout.id) {
                settings.workout = '';
                save();
              }
              render();
              say(`„${workout.name}“ ist gelöscht. Gefahrene Trainings bleiben im Verlauf.`);
            },
            (error: unknown) => {
              recorder.note('Training', `Löschen: ${errorText(error)}`);
              say(`Löschen gescheitert: ${errorText(error)}`, true);
            },
          );
        }),
      ),
    );
  }

  const none = h('div', {});
  function render(): void {
    ftp.set(`${Math.round(settings.ftpWatts)} W`);
    none.replaceChildren(item('', h('strong', {}, 'Ohne Training'), h('span', { class: 'route-kind' }, 'freie Fahrt')));
    templates.replaceChildren(...TEMPLATES.map(row));
    own.replaceChildren(...workouts.own.map(row));
    ownEmpty.hidden = workouts.own.length > 0;
  }

  return {
    element: h('div', { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Trainings'),
        h('div', { class: 'actions' }, button('Neues Training', () => actions.edit(newWorkout(Date.now()), true)), button('Fertig', actions.back, 'primary')),
      ),
      status,
      none,
      h('div', { class: 'grid' },
        card('Rolle im Training', segmented<PowerMode>(MODES, settings.workoutMode, (value) => {
          settings.workoutMode = value;
          setText(modeHint, MODE_HINT[value]);
          save();
        }), modeHint),
        card('FTP', ftp.element, h('p', { class: 'hint' }, 'Die Leistung, die du etwa eine Stunde halten kannst. Alle Ziele in Prozent hängen daran. Der FTP-Test unten schlägt einen Wert vor.')),
      ),
      h('h2', {}, 'Eigene Trainings'), ownEmpty, own,
      h('h2', {}, 'Vorlagen'), templates,
    ),
    show() {
      render();
      void workouts.load().then(() => {
        render();
        if (workouts.problem) say(`Eigene Trainings sind nicht lesbar: ${workouts.problem}`, true);
      });
    },
  };
}
