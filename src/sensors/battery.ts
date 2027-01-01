import { PacketError } from './csc';
import type { PacketDecoder, SensorProfile } from './types';
import { CHARACTERISTIC, SERVICE } from './uuids';

class BatteryDecoder implements PacketDecoder {
  decode(data: DataView) {
    if (data.byteLength < 1) throw new PacketError('Leeres Paket');
    const percent = data.getUint8(0);
    return {
      text: `Batterie ${percent} %`,
      measurements: [{ metric: 'battery' as const, value: percent <= 100 ? percent : null }],
    };
  }
  tick() {
    return [];
  }
  reset() {}
}

export const batteryProfile: SensorProfile = {
  service: SERVICE.battery,
  characteristic: CHARACTERISTIC.batteryLevel,
  required: false,
  createDecoder: () => new BatteryDecoder(),
};
