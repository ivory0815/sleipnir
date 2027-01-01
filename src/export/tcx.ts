import { segmentsOf, type RideRecord, type RideSample } from '../ride/record';

/** Namensräume sind nur Bezeichner, es wird nichts geladen. */
const TCX = 'http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2';
const EXTENSION = 'http://www.garmin.com/xmlschemas/ActivityExtension/v2';

const iso = (ms: number): string => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
const whole = (value: number, max: number): number => Math.min(max, Math.max(0, Math.round(value)));
const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Garmins älteres XML-Format, als Ersatz falls ein Dienst FIT ablehnt. Pausen trennen die Tracks. */
export function createTcx(record: RideRecord): string {
  const { summary } = record;
  const segments = segmentsOf(record);
  const start = iso(segments[0]!.start);
  const heart = (tag: string, value: number | null): string =>
    value === null || value < 1 ? '' : `<${tag}><Value>${whole(value, 255)}</Value></${tag}>`;
  const cadence = (value: number | null): string => (value === null ? '' : `<Cadence>${whole(value, 254)}</Cadence>`);

  // Die Reihenfolge der Elemente ist im Schema vorgeschrieben.
  const point = (sample: RideSample): string =>
    `<Trackpoint><Time>${iso(sample.t * 1000)}</Time>` +
    `<AltitudeMeters>${sample.height}</AltitudeMeters><DistanceMeters>${sample.distance}</DistanceMeters>` +
    heart('HeartRateBpm', sample.heartRate) +
    cadence(sample.cadence) +
    `<Extensions><TPX xmlns="${EXTENSION}"><Speed>${sample.speed}</Speed><Watts>${whole(sample.watts, 65_535)}</Watts></TPX></Extensions>` +
    '</Trackpoint>';
  const tracks = segments
    .filter(({ samples }) => samples.length > 0)
    .map(({ samples }) => `<Track>\n${samples.map(point).join('\n')}\n</Track>`);

  return `<?xml version="1.0" encoding="UTF-8"?>
<TrainingCenterDatabase xmlns="${TCX}">
<Activities>
<Activity Sport="Biking">
<Id>${start}</Id>
<Lap StartTime="${start}">
<TotalTimeSeconds>${summary.seconds.toFixed(2)}</TotalTimeSeconds>
<DistanceMeters>${summary.distance.toFixed(2)}</DistanceMeters>
<MaximumSpeed>${summary.maxSpeed.toFixed(3)}</MaximumSpeed>
<Calories>${
    // Pflichtfeld. Faustregel: 1 kJ an der Kurbel entspricht etwa 1 kcal Verbrauch.
    whole(summary.workKj, 65_535)
  }</Calories>
${heart('AverageHeartRateBpm', summary.averageHeartRate)}${heart('MaximumHeartRateBpm', summary.maxHeartRate)}<Intensity>Active</Intensity>
${cadence(summary.averageCadence)}<TriggerMethod>Manual</TriggerMethod>
${tracks.join('\n')}
<Extensions><LX xmlns="${EXTENSION}"><AvgSpeed>${summary.averageSpeed.toFixed(3)}</AvgSpeed>${
    summary.maxCadence === null ? '' : `<MaxBikeCadence>${whole(summary.maxCadence, 254)}</MaxBikeCadence>`
  }<AvgWatts>${whole(summary.averageWatts, 65_535)}</AvgWatts><MaxWatts>${whole(summary.maxWatts, 65_535)}</MaxWatts></LX></Extensions>
</Lap>
<Notes>${escape(`Sleipnir, ${record.course}${record.demo ? ', Demo mit simulierten Werten' : ''}`)}</Notes>
</Activity>
</Activities>
</TrainingCenterDatabase>
`;
}
