import type { GattCharacteristic, GattServer, GattService } from './gatt';
import type { ServiceInfo } from './types';
import { ALL_SERVICES, KNOWN_CHARACTERISTICS, uuid } from './uuids';

const PROPERTY_NAMES = [
  'read',
  'write',
  'writeWithoutResponse',
  'notify',
  'indicate',
  'broadcast',
  'authenticatedSignedWrites',
  'reliableWrite',
  'writableAuxiliaries',
] as const;

export interface DiscoveredCharacteristic {
  service: string;
  uuid: string;
  properties: string[];
  handle: GattCharacteristic;
}

export function propertiesOf(characteristic: GattCharacteristic): string[] {
  const properties = (characteristic.properties ?? {}) as Record<string, unknown>;
  return PROPERTY_NAMES.filter((name) => properties[name] === true);
}

/**
 * Listet Dienste und Characteristics auf. Klappt das Auflisten nicht (nicht jeder
 * Browser kann es zuverlässig), werden die bekannten Kennungen einzeln abgefragt.
 */
export async function discover(
  server: GattServer,
  requiredServices: readonly string[],
): Promise<{ services: ServiceInfo[]; characteristics: DiscoveredCharacteristic[] }> {
  const handles = new Map<string, GattService>();
  for (const service of await orEmpty(() => server.getPrimaryServices())) {
    handles.set(uuid(service.uuid), service);
  }
  if (handles.size === 0 || requiredServices.some((id) => !handles.has(id))) {
    for (const id of ALL_SERVICES) {
      if (handles.has(id)) continue;
      const service = await orNull(() => server.getPrimaryService(id));
      if (service) handles.set(id, service);
    }
  }

  const services: ServiceInfo[] = [];
  const characteristics: DiscoveredCharacteristic[] = [];
  for (const [serviceId, service] of handles) {
    let found = await orEmpty(() => service.getCharacteristics());
    if (found.length === 0) {
      found = [];
      for (const id of KNOWN_CHARACTERISTICS[serviceId] ?? []) {
        const characteristic = await orNull(() => service.getCharacteristic(id));
        if (characteristic) found.push(characteristic);
      }
    }
    const entries = found.map((handle) => ({
      service: serviceId,
      uuid: uuid(handle.uuid),
      properties: propertiesOf(handle),
      handle,
    }));
    characteristics.push(...entries);
    services.push({
      uuid: serviceId,
      characteristics: entries.map(({ uuid, properties }) => ({ uuid, properties })),
    });
  }
  return { services, characteristics };
}

async function orEmpty<T>(call: () => Promise<T[]>): Promise<T[]> {
  return (await orNull(call)) ?? [];
}

async function orNull<T>(call: () => Promise<T>): Promise<T | null> {
  try {
    return await call();
  } catch {
    return null;
  }
}
