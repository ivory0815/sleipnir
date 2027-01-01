import { formatDuration } from '../lib/format';
import type { RideSession } from '../ride/session';
import { inBand, INTENSITY_RANGE, INTENSITY_STEP, type WorkoutCue, type WorkoutRun } from '../workout/run';
import { BLOCK_NAMES, totalSeconds, type WorkoutStep } from '../workout/workout';
import { button, h, setText } from './dom';
import { createWorkoutProfile } from './workoutProfile';

/** "Belastung 2/5" */
export const stepName = ({ kind, round }: Pick<WorkoutStep, 'kind' | 'round'>): string => BLOCK_NAMES[kind] + (round ? ` ${round[0]}/${round[1]}` : '');

/** Was gilt, jetzt oder gleich. erg = die Rolle hält die Leistung selbst. */
export function cueText({ phase, watts, same, seconds }: WorkoutCue, erg: boolean): string {
  const setting = `${watts} W`;
  if (phase === 'soon') {
    const start = `In ${Math.max(1, seconds)} s`;
    if (watts === null) return `${start} geschafft`;
    // Nichts zu tun, also auch kein Countdown: Die Restzeit steht ohnehin groß darüber.
    return same ? `${setting} bleibt` : `${start}: ${setting}`;
  }
  if (watts === null) return 'Geschafft';
  if (same) return `Weiter mit ${setting}`;
  return erg ? `Jetzt ${setting}` : `Fahr ${setting}`;
}

/** Restzeit: 0:00 erst, wenn der Block wirklich vorbei ist. */
export const remaining = (seconds: number): string => formatDuration(Math.ceil(seconds) * 1000);

/** Anzeige und Tasten eines Trainings während der Fahrt. */
export function createTrainingPanel(session: RideSession, run: WorkoutRun, isErg: () => boolean, onChange: () => void): { panel: HTMLElement; controls: HTMLElement; render(): void } {
  const { state } = run;
  const total = totalSeconds(state.steps);
  const cell = (label: string, unit: string, variant = '') => {
    const value = h('output', {}, '–');
    const note = h('p', { class: 'training-note' });
    return { value, note, element: h('div', { class: `training-cell ${variant}`.trim() }, h('p', { class: 'metric-label' }, label), h('p', { class: 'training-value' }, value, h('span', {}, unit)), note) };
  };
  const target = cell('Ziel', 'W');
  const actual = cell('Ist', 'W', 'actual');
  const left = cell('Block noch', '');
  const name = h('strong', {});
  const place = h('span', {});
  const next = h('p', { class: 'training-next', role: 'status' });
  const nextText = h('strong', {});
  const nextNote = h('span', {});
  next.append(nextText, nextNote);
  const profile = createWorkoutProfile(state.steps, state.ftpWatts);
  const panel = h('section', { class: 'training-panel', 'aria-label': 'Training' },
    h('p', { class: 'training-head' }, name, place),
    h('div', { class: 'training-main' }, target.element, actual.element, left.element),
    next,
    profile.element,
  );

  const act = (label: string, name: string, action: () => void): HTMLButtonElement => {
    const element = button(label, () => {
      action();
      onChange();
    });
    element.setAttribute('aria-label', name);
    return element;
  };
  const easier = act(`−${INTENSITY_STEP} %`, 'Training leichter', () => run.changeIntensity(-INTENSITY_STEP));
  const harder = act(`+${INTENSITY_STEP} %`, 'Training schwerer', () => run.changeIntensity(INTENSITY_STEP));
  const intensity = h('output', { class: 'training-intensity', 'aria-label': 'Intensität' });
  const skip = act('Überspringen', 'Block überspringen', () => run.skip());
  const controls = h('div', { class: 'ride-panel training-controls' }, easier, intensity, harder, skip);

  function targetNote(step: WorkoutStep): string {
    if (step.kind === 'test') return 'mit + und − anpassen';
    return step.cadence === null ? '' : `Vorgabe ${step.cadence} U/min`;
  }

  return {
    panel,
    controls,
    render() {
      const { step, current, target: watts } = run;
      setText(intensity, `${state.intensity} %`);
      easier.disabled = !step || step.kind === 'test' || state.intensity <= INTENSITY_RANGE[0];
      harder.disabled = !step || step.kind === 'test' || state.intensity >= INTENSITY_RANGE[1];
      skip.disabled = !step;
      const power = session.watts;
      setText(actual.value, String(Math.round(power)));
      if (!step || watts === null) {
        setText(name, state.name);
        setText(place, `${state.laps.length} Blöcke`);
        setText(target.value, '–');
        setText(target.note, '');
        setText(actual.note, '');
        delete actual.element.dataset['state'];
        setText(left.value, '0:00');
        setText(nextText, 'Geschafft');
        setText(nextNote, 'Weiterrollen oder beenden');
        next.dataset['phase'] = 'end';
        profile.set(1);
        return;
      }
      const seconds = run.left;
      const done = totalSeconds(state.steps.slice(0, state.index)) + step.seconds - seconds;
      setText(name, stepName(step));
      setText(place, `Block ${state.index + 1}/${state.steps.length}, gesamt noch ${remaining(total - done)}`);
      setText(target.value, String(watts));
      setText(target.note, targetNote(step));
      const fits = inBand(power, watts);
      setText(actual.note, step.kind === 'test' || !state.started ? '' : fits ? 'im Ziel' : power < watts ? 'zu wenig' : 'zu viel');
      actual.element.dataset['state'] = step.kind === 'test' || !state.started ? '' : fits ? 'good' : 'off';
      setText(left.value, remaining(seconds));
      profile.set(done / total);

      const following = state.steps[state.index + 1];
      const followingText = following ? `${stepName(following)}, ${formatDuration(following.seconds * 1000)}` : '';
      if (!state.started) {
        setText(nextText, `Start mit ${session.targetWatts} W`);
        setText(nextNote, 'Los geht es mit dem ersten Tritt');
        next.dataset['phase'] = 'done';
      } else if (current) {
        setText(nextText, cueText(current, isErg()));
        setText(nextNote, current.phase === 'soon' ? followingText : stepName(step));
        next.dataset['phase'] = current.phase;
      } else {
        setText(nextText, following ? `Danach ${run.targetAt(state.index + 1)} W` : 'Letzter Block');
        setText(nextNote, followingText);
        next.dataset['phase'] = 'idle';
      }
    },
  };
}
