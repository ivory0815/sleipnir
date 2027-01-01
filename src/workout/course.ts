import { Track, type Route } from '../ride/route';
import { thereAndBack } from '../ride/surroundings';
import { totalSeconds, type WorkoutStep } from './workout';

/** Schneller als das (43 km/h) ist im Mittel niemand unterwegs, m/s. */
const TOP_SPEED = 12;

/**
 * Strecke für eine Trainingsfahrt. Eine Strecke von A nach B, auf der das Ziel vor dem Trainingsende
 * kommen könnte, wird zum Pendel: am Ziel zurück zum Start und wieder hin. Hängt nur am Ablauf und an der
 * Strecke, nach dem Neuladen kommt also dasselbe heraus.
 */
export function courseForWorkout(route: Route, steps: readonly WorkoutStep[]): Route {
  if (route.loop || !(route instanceof Track) || route.length >= totalSeconds(steps) * TOP_SPEED) return route;
  const { times: _, surroundings, ...data } = route.data;
  const back = (values: readonly number[]): number[] => [...values, ...values.slice(0, -1).reverse()];
  return new Track({ ...data, loop: true, length: data.length * 2, heights: back(data.heights), xs: back(data.xs), zs: back(data.zs), ...(surroundings && { surroundings: thereAndBack(surroundings, data.length) }) });
}
